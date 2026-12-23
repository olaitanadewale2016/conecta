import { describe, it, expect } from "vitest";
import {
  DEFAULT_CURRENCY,
  getCurrencySymbol,
  resolveGatewayCurrency,
} from "../../shared/payment-currencies";
import {
  formatBilingualBibleStatus,
  getTimeOfDayHeaderLabel,
} from "../services/whatsapp-transport/status-content.service";
import {
  DEFAULT_SAFETY_CONFIG,
  decryptAuthState,
  encryptAuthState,
  getCachedJidExists,
  getWarmupLimits,
  isDuplicateOutboundMessage,
  isRecipientOptedOut,
  isTimeInQuietHours,
  markRecipientOptOutIfKeyword,
  recordOutboundMessageHash,
  setCachedJidExists,
} from "../services/whatsapp-transport/anti-ban-safety";
import { computeDailySlots } from "../cron/status-scheduler.cron";
import {
  BIBLE_TOTAL_BOOKS,
  BIBLE_TOTAL_CHAPTERS,
  BIBLE_TOTAL_VERSES,
  formatBibleRef,
  getBibleProgress,
  getNextBibleVerse,
  normalizeBibleCursor,
  parseBibleRef,
} from "../../shared/bible-canon";
import {
  extractQuickReplyButtonsForPoll,
  formatMetaMessageResponse,
  renderTemplateTextForTransport,
} from "../services/whatsapp-transport/transport-dispatcher.service";
import {
  getGeminiApiKeyPool,
  getOrderedGeminiKeysForAttempt,
  markGeminiKeyFailure,
  markGeminiKeySuccess,
  resetGeminiKeyPoolStateForTests,
} from "../services/ai.service";

describe("Currency registry & responsive gateway switching", () => {
  it("defaults to NGN and renders Naira symbol ₦", () => {
    expect(DEFAULT_CURRENCY).toBe("NGN");
    expect(getCurrencySymbol("NGN")).toBe("₦");
    expect(getCurrencySymbol("ngn")).toBe("₦");
    expect(getCurrencySymbol("USD")).toBe("$");
    expect(getCurrencySymbol("INR")).toBe("₹");
  });

  it("keeps current currency when gateway supports it", () => {
    const resolved = resolveGatewayCurrency(
      { providerKey: "paystack", supportedCurrencies: ["NGN", "GHS", "USD"] },
      "NGN",
      { USD: { monthly: "20", annual: "200" } }
    );
    expect(resolved).toBe("NGN");
  });

  it("switches to gateway default or priced currency when unsupported", () => {
    const stripeForNgn = resolveGatewayCurrency(
      { providerKey: "stripe", supportedCurrencies: ["USD", "EUR", "GBP"] },
      "NGN",
      { USD: { monthly: "15", annual: "150" } }
    );
    expect(stripeForNgn).toBe("USD");

    const razorpayForNgn = resolveGatewayCurrency(
      { providerKey: "razorpay", supportedCurrencies: ["INR"] },
      "NGN",
      null
    );
    expect(razorpayForNgn).toBe("INR");
  });
});

describe("Bilingual Bible status formatting (English + Yoruba ✝)", () => {
  it("formats a single verse with English, cross divider, and Yoruba translation", () => {
    const text = formatBilingualBibleStatus({
      reference: "Psalm 23:1",
      englishText: "The LORD is my shepherd; I shall not want.",
      translatedText: "Olúwa ni olùṣọ́-àgùntàn mi; èmi kì yóò ṣe aláìní.",
      translationLabel: "Yoruba — Bibeli Mímọ́",
    });

    expect(text).toContain("✝ *Daily Word* • Psalm 23:1 (KJV)");
    expect(text).toContain("The LORD is my shepherd; I shall not want.");
    expect(text).toContain("━━━━━━━━ ✝ ━━━━━━━━");
    expect(text).toContain("Olúwa ni olùṣọ́-àgùntàn mi; èmi kì yóò ṣe aláìní.");
    expect(text).toContain("Yoruba — Bibeli Mímọ́");
    expect(text.length).toBeLessThanOrEqual(700);
  });
});

describe("Baileys anti-ban safety guardrails", () => {
  it("enforces conservative warm-up caps, min spacing, and 48h auto-throttle", () => {
    const day0 = getWarmupLimits(new Date(), DEFAULT_SAFETY_CONFIG);
    expect(day0.maxStatuses).toBe(12);
    expect(day0.maxMessages).toBe(15);
    expect(day0.minIntervalMinutes).toBe(40);

    const day45 = getWarmupLimits(
      new Date(Date.now() - 45 * 24 * 60 * 60 * 1000),
      DEFAULT_SAFETY_CONFIG
    );
    expect(day45.maxStatuses).toBe(18);
    expect(day45.minIntervalMinutes).toBe(40);
    expect(day45.isThrottled).toBe(false);

    const throttled = getWarmupLimits(
      new Date(Date.now() - 45 * 24 * 60 * 60 * 1000),
      DEFAULT_SAFETY_CONFIG,
      new Date(Date.now() + 12 * 60 * 60 * 1000)
    );
    expect(throttled.isThrottled).toBe(true);
    expect(throttled.maxStatuses).toBe(9);
    expect(throttled.minIntervalMinutes).toBeGreaterThanOrEqual(90);
  });

  it("rotates time-of-day headers for natural engagement mix", () => {
    expect(getTimeOfDayHeaderLabel("07:00", "Daily Word", 0)).toBe("Morning Word");
    expect(getTimeOfDayHeaderLabel("13:00", "Daily Word", 0)).toBe("Midday Word");
    expect(getTimeOfDayHeaderLabel("19:00", "Daily Word", 0)).toBe("Evening Word");
    expect(getTimeOfDayHeaderLabel("07:00", "Pastor Tunde Daily", 0)).toBe("Pastor Tunde Daily");
  });

  it("handles overnight quiet hours correctly", () => {
    expect(isTimeInQuietHours("23:15", "22:30", "06:00")).toBe(true);
    expect(isTimeInQuietHours("05:00", "22:30", "06:00")).toBe(true);
    expect(isTimeInQuietHours("09:00", "22:30", "06:00")).toBe(false);
  });

  it("round-trips encrypted auth state JSON", () => {
    const sample = JSON.stringify({ creds: { noiseKey: "abc123" }, keys: {} });
    const enc = encryptAuthState(sample);
    expect(enc).not.toContain("abc123");
    expect(decryptAuthState(enc)).toBe(sample);
  });
});

describe("Status daily slot scheduler", () => {
  it("spreads posts evenly within window respecting min interval", () => {
    const slots = computeDailySlots({
      postsPerDay: 3,
      scheduleMode: "even_window",
      windowStart: "07:00",
      windowEnd: "21:00",
      minIntervalMinutes: 30,
      maxAllowed: 12,
    });
    expect(slots).toEqual(["07:00", "14:00", "21:00"]);
  });

  it("respects fixed times and caps to warm-up maximum", () => {
    const slots = computeDailySlots({
      postsPerDay: 5,
      scheduleMode: "fixed_times",
      windowStart: "07:00",
      windowEnd: "21:00",
      fixedTimes: ["07:00", "11:00", "15:00", "19:00"],
      minIntervalMinutes: 30,
      maxAllowed: 2,
    });
    expect(slots).toEqual(["07:00", "11:00"]);
  });
});

describe("Canonical 66-book Bible continuous progression", () => {
  it("contains exact Protestant canon totals (66 books, 1,189 chapters, 31,102 verses)", () => {
    expect(BIBLE_TOTAL_BOOKS).toBe(66);
    expect(BIBLE_TOTAL_CHAPTERS).toBe(1189);
    expect(BIBLE_TOTAL_VERSES).toBe(31102);
  });

  it("advances verse-by-verse within a chapter", () => {
    const next = getNextBibleVerse({ book: "John", chapter: 3, verse: 16 });
    expect(formatBibleRef(next)).toBe("John 3:17");
    expect(next.chapterCompleted).toBe(false);
    expect(next.bookCompleted).toBe(false);
  });

  it("rolls over cleanly to the next chapter when a chapter ends", () => {
    const next = getNextBibleVerse({ book: "Genesis", chapter: 1, verse: 31 });
    expect(formatBibleRef(next)).toBe("Genesis 2:1");
    expect(next.chapterCompleted).toBe(true);
    expect(next.bookCompleted).toBe(false);
  });

  it("rolls over cleanly to the next book when a book ends (including 1-chapter books)", () => {
    const afterGenesis = getNextBibleVerse({ book: "Genesis", chapter: 50, verse: 26 });
    expect(formatBibleRef(afterGenesis)).toBe("Exodus 1:1");
    expect(afterGenesis.chapterCompleted).toBe(true);
    expect(afterGenesis.bookCompleted).toBe(true);

    const afterObadiah = getNextBibleVerse({ book: "Obadiah", chapter: 1, verse: 21 });
    expect(formatBibleRef(afterObadiah)).toBe("Jonah 1:1");
    expect(afterObadiah.bookCompleted).toBe(true);
  });

  it("wraps around to Genesis 1:1 after Revelation 22:21", () => {
    const wrapped = getNextBibleVerse({ book: "Revelation", chapter: 22, verse: 21 });
    expect(formatBibleRef(wrapped)).toBe("Genesis 1:1");
    expect(wrapped.bibleCompleted).toBe(true);
  });

  it("normalizes out-of-range starts, parses references, and reports progress", () => {
    const clamped = normalizeBibleCursor({ book: "Psalm", chapter: 117, verse: 99 });
    expect(formatBibleRef(clamped)).toBe("Psalms 117:2");
    expect(parseBibleRef("1 Corinthians 13:4")).toEqual({
      book: "1 Corinthians",
      chapter: 13,
      verse: 4,
    });
    const startProg = getBibleProgress({ book: "Genesis", chapter: 1, verse: 1 });
    expect(startProg.verseIndex).toBe(1);
    const endProg = getBibleProgress({ book: "Revelation", chapter: 22, verse: 21 });
    expect(endProg.verseIndex).toBe(31102);
    expect(endProg.percent).toBe(100);
  });
});

describe("Baileys unified transport helpers", () => {
  it("renders templates with variables from Meta components or flat parameters", () => {
    const renderedFromComponents = renderTemplateTextForTransport(
      {
        header: "Hello {{1}}",
        body: "Your order {{1}} for {{2}} is confirmed.",
        footer: "Thank you for choosing Conecta",
      },
      {
        components: [
          { type: "header", parameters: [{ type: "text", text: "Adaeze" }] },
          {
            type: "body",
            parameters: [
              { type: "text", text: "#1042" },
              { type: "text", text: "₦15,000" },
            ],
          },
        ],
      }
    );
    expect(renderedFromComponents).toContain("*Hello Adaeze*");
    expect(renderedFromComponents).toContain("Your order #1042 for ₦15,000 is confirmed.");
    expect(renderedFromComponents).toContain("_Thank you for choosing Conecta_");

    const withButtons = renderTemplateTextForTransport({
      body: "Choose an option:",
      buttons: [
        { type: "QUICK_REPLY", text: "Yes, send details" },
        { type: "URL", text: "Visit Site", url: "https://example.com" },
        { type: "PHONE_NUMBER", text: "Call Support", phone_number: "+2348030000000" },
      ],
    });
    expect(withButtons).toContain("1. *Yes, send details*");
    expect(withButtons).toContain("🔗 *Visit Site:* https://example.com");
    expect(withButtons).toContain("📞 *Call Support:* +2348030000000");
    expect(withButtons).toContain("_Reply with an option number above_");

    const pollOptions = extractQuickReplyButtonsForPoll({
      buttons: [
        { type: "QUICK_REPLY", text: "Yes, send details" },
        { type: "QUICK_REPLY", text: "Talk to agent" },
        { type: "URL", text: "Visit Site", url: "https://example.com" },
        { type: "QUICK_REPLY", text: "Yes, send details" }, // duplicate removed
      ],
    });
    expect(pollOptions).toEqual(["Yes, send details", "Talk to agent"]);

    const singleQuickReply = extractQuickReplyButtonsForPoll({
      buttons: [{ type: "QUICK_REPLY", text: "Only one" }],
    });
    expect(singleQuickReply).toEqual([]);

    const withoutQuickReplyText = renderTemplateTextForTransport(
      {
        body: "Choose an option:",
        buttons: [
          { type: "QUICK_REPLY", text: "Yes" },
          { type: "QUICK_REPLY", text: "No" },
          { type: "URL", text: "Visit Site", url: "https://example.com" },
        ],
      },
      { omitQuickReplies: true }
    );
    expect(withoutQuickReplyText).not.toContain("_Reply with an option number above_");
    expect(withoutQuickReplyText).toContain("🔗 *Visit Site:* https://example.com");
  });

  it("formats Baileys send results into Meta-compatible webhook/message shape", () => {
    const resp = formatMetaMessageResponse("+234 803 000 0000", "msg_123", "baileys");
    expect(resp.messaging_product).toBe("whatsapp");
    expect(resp.contacts[0].wa_id).toBe("2348030000000");
    expect(resp.messages[0].id).toBe("msg_123");
    expect(resp._sentVia).toBe("baileys");
  });

  it("tracks STOP opt-outs, suppresses duplicate messages, and caches number checks", () => {
    const sid = "sess_test_antiban";
    expect(markRecipientOptOutIfKeyword(sid, "2348011112222", "STOP")).toBe(true);
    expect(isRecipientOptedOut(sid, "2348011112222")).toBe(true);
    expect(markRecipientOptOutIfKeyword(sid, "2348033334444", "Amen thank you")).toBe(false);
    expect(isRecipientOptedOut(sid, "2348033334444")).toBe(false);

    const jid = "2348033334444@s.whatsapp.net";
    expect(isDuplicateOutboundMessage(sid, jid, "Hello friend")).toBe(false);
    recordOutboundMessageHash(sid, jid, "Hello friend");
    expect(isDuplicateOutboundMessage(sid, jid, "  hello   friend ")).toBe(true);

    expect(getCachedJidExists(sid, "2348099998888")).toBe(null);
    setCachedJidExists(sid, "2348099998888", false);
    expect(getCachedJidExists(sid, "2348099998888")).toBe(false);
  });
});

describe("Gemini API key round-robin rotation & silent failover", () => {
  it("deduplicates keys from DB, GEMINI_API_KEYS, and numbered env vars and rotates cleanly", () => {
    resetGeminiKeyPoolStateForTests();
    const prevKeys = process.env.GEMINI_API_KEYS;
    const prevK1 = process.env.GEMINI_API_KEY;
    const prevK2 = process.env.GEMINI_API_KEY_2;

    try {
      process.env.GEMINI_API_KEYS = "key_b, key_c, key_b";
      process.env.GEMINI_API_KEY = "key_a";
      process.env.GEMINI_API_KEY_2 = "key_d";

      const pool = getGeminiApiKeyPool("key_a, key_b");
      expect(pool).toEqual(["key_a", "key_b", "key_c", "key_d"]);

      const attempt1 = getOrderedGeminiKeysForAttempt("key_a, key_b");
      const attempt2 = getOrderedGeminiKeysForAttempt("key_a, key_b");
      const attempt3 = getOrderedGeminiKeysForAttempt("key_a, key_b");
      expect(attempt1[0]).toBe("key_a");
      expect(attempt2[0]).toBe("key_b");
      expect(attempt3[0]).toBe("key_c");

      // Simulate 429 cooldown on key_d; it should be skipped automatically
      expect(markGeminiKeyFailure("key_d", 429, "RESOURCE_EXHAUSTED")).toBe(true);
      const after429 = getOrderedGeminiKeysForAttempt("key_a, key_b");
      expect(after429).not.toContain("key_d");

      // Recovery clears cooldown
      markGeminiKeySuccess("key_d");
      const afterRecovery = getOrderedGeminiKeysForAttempt("key_a, key_b");
      expect(afterRecovery).toContain("key_d");
    } finally {
      if (prevKeys === undefined) delete process.env.GEMINI_API_KEYS;
      else process.env.GEMINI_API_KEYS = prevKeys;
      if (prevK1 === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevK1;
      if (prevK2 === undefined) delete process.env.GEMINI_API_KEY_2;
      else process.env.GEMINI_API_KEY_2 = prevK2;
      resetGeminiKeyPoolStateForTests();
    }
  });
});
