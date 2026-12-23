/**
 * ============================================================
 * © 2025 Diploy — a brand of Bisht Technologies Private Limited
 * Original Author: BTPL Engineering Team
 * Website: https://diploy.in
 * Contact: cs@diploy.in
 *
 * Distributed under the Envato / CodeCanyon License Agreement.
 * Licensed to the purchaser for use as defined by the
 * Envato Market (CodeCanyon) Regular or Extended License.
 *
 * You are NOT permitted to redistribute, resell, sublicense,
 * or share this source code, in whole or in part.
 * Respect the author's rights and Envato licensing terms.
 * ============================================================
 */

import {
  Plus,
  LogOut,
  Settings,
  User,
  Menu,
  ScrollText,
  Headphones,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLocation } from "wouter";
import { useState, useRef, useEffect } from "react";
import { useAuth } from "@/contexts/auth-context";

import { useSidebar } from "@/contexts/sidebar-context";
import { LanguageSelector } from "../language-selector";
import { useTranslation } from "@/lib/i18n";
import NotificationBell from "@/components/notification/NotificationBell";

interface HeaderProps {
  title: string;
  subtitle?: string;
  action?: {
    label: string;
    onClick: () => void;
  };
  userPhotoUrl?: string;
}

export default function Header({
  title,
  subtitle,
  action,
  userPhotoUrl,
}: HeaderProps) {
  const [, setLocation] = useLocation();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const { user, logout } = useAuth();
  const { t } = useTranslation();

  const username = (user?.firstName || "") + " " + (user?.lastName || "");

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const { isOpen, toggle } = useSidebar();

  // UI unchanged --------------------------------------
  return (
    <>
      <header className="bg-white shadow-sm border-b border-gray-100 px-3 sm:px-6 py-3 sm:py-4">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
            <button
              onClick={toggle}
              className="lg:hidden p-2 shrink-0 bg-white border border-gray-200 rounded-lg shadow-sm hover:bg-gray-50"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4 text-gray-700" />
            </button>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg lg:text-2xl font-bold text-gray-900 truncate">
                {title}
              </h1>
              {subtitle && (
                <p className="text-sm text-gray-600 hidden lg:block truncate">
                  {subtitle}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            {action && (
              <div className="hidden sm:block">
                <Button
                  onClick={action.onClick}
                  size="sm"
                  className="bg-green-600 hover:bg-green-700 text-white px-3 flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>{action.label}</span>
                </Button>
              </div>
            )}
            <div className="hidden md:block">
              <LanguageSelector />
            </div>

            {user?.role != "superadmin" && (
              <>
                <button
                  onClick={() => setLocation("/settings?tab=support")}
                  className="hidden sm:inline-flex p-2 rounded-lg hover:bg-gray-100 transition-colors"
                  title="Support"
                >
                  <Headphones className="w-5 h-5 text-gray-600" />
                </button>
                <button
                  onClick={() => setLocation("/settings?tab=message_logs")}
                  className="hidden sm:inline-flex p-2 rounded-lg hover:bg-gray-100 transition-colors"
                  title="Message Logs"
                >
                  <ScrollText className="w-5 h-5 text-gray-600" />
                </button>
                <NotificationBell />
              </>
            )}

            <div className="relative shrink-0" ref={dropdownRef}>
              <button
                className="w-8 h-8 sm:w-10 sm:h-10 rounded-full overflow-hidden border-2 border-gray-200"
                onClick={() => setDropdownOpen((x) => !x)}
              >
                <img
                  src={
                    userPhotoUrl ||
                    `https://ui-avatars.com/api/?name=${encodeURIComponent(
                      username
                    )}`
                  }
                  className="w-full h-full object-cover"
                />
              </button>

              {dropdownOpen && (
                <div className="absolute right-0 mt-2 w-48 bg-white border rounded-lg shadow-lg z-50">
                  <div className="px-4 py-2 border-b text-gray-800 font-semibold">
                    {username}
                  </div>

                  <button
                    className="flex items-center w-full px-4 py-2 hover:bg-gray-100"
                    onClick={() => {
                      setLocation("/settings");
                      setDropdownOpen(false);
                    }}
                  >
                    <Settings className="w-4 h-4 mr-2" />  {t("Landing.header.Settings")}
                  </button>

                  <button
                    className="flex items-center w-full px-4 py-2 hover:bg-gray-100"
                    onClick={() => {
                      setLocation("/account");
                      setDropdownOpen(false);
                    }}
                  >
                    <User className="w-4 h-4 mr-2" />  {t("Landing.header.Account")}
                  </button>

                  <button
                    className="flex items-center w-full px-4 py-2 hover:bg-gray-100"
                    onClick={logout}
                  >
                    <LogOut className="w-4 h-4 mr-2" />   {t("Landing.header.logout")}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {action && (
          <div className="sm:hidden mt-2.5">
            <Button
              onClick={action.onClick}
              size="sm"
              className="w-full bg-green-600 hover:bg-green-700 text-white flex items-center justify-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>{action.label}</span>
            </Button>
          </div>
        )}
      </header>

    </>
  );
}
