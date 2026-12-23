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

import React, { useState, useEffect } from "react";
import { useTranslation } from "@/lib/i18n";
import {
  Briefcase,
  MapPin,
  Clock,
  Users,
  Heart,
  Zap,
  Globe,
  TrendingUp,
  ArrowRight,
  Search,
} from "lucide-react";
import { Link } from "wouter";

const Careers = () => {
  const { t } = useTranslation();
  const [selectedDepartment, setSelectedDepartment] = useState("all");

  // Get translated data
  const departments = t("careers.positions.departments") as unknown as Array<{
    id: string;
    name: string;
  }>;

  const stats = t("careers.stats") as unknown as Array<{
    number: string;
    label: string;
  }>;

  const benefits = t("careers.benefits.list") as unknown as Array<{
    title: string;
    description: string;
  }>;

  const values = t("careers.values.list") as unknown as Array<{
    title: string;
    description: string;
  }>;
  const [jobs, setJobs] = useState<Array<{
    id: number;
    title: string;
    department: string;
    location: string;
    type: string;
    experience: string;
    description: string;
    requirements: string[];
    posted: string;
  }>>([
    {
      id: 1,
      title: "Customer Success & Onboarding Specialist",
      department: "support",
      location: "Lagos, Nigeria / Remote",
      type: "Full-time",
      experience: "1–3 years",
      description:
        "Help Nigerian businesses, creators, and teams connect WhatsApp, set up automated Status schedules, and succeed with Conecta.",
      requirements: ["Customer Support", "WhatsApp Business Tools", "Clear Communication", "Problem Solving"],
      posted: "Open",
    },
    {
      id: 2,
      title: "Growth & Partnerships Associate",
      department: "marketing",
      location: "Lagos, Nigeria / Hybrid",
      type: "Full-time",
      experience: "2+ years",
      description:
        "Grow Conecta adoption across SMEs, e-commerce vendors, schools, and clinics in Nigeria through campaigns and partnerships.",
      requirements: ["Digital Marketing", "Social & Content Growth", "Lead Generation", "Analytics"],
      posted: "Open",
    },
    {
      id: 3,
      title: "Full Stack TypeScript Developer",
      department: "engineering",
      location: "Remote (Nigeria)",
      type: "Full-time",
      experience: "2–4 years",
      description:
        "Build reliable messaging workflows, AI automation features, Paystack billing integrations, and responsive UI across React, Node.js, and PostgreSQL.",
      requirements: ["React / TypeScript", "Node.js / Express", "PostgreSQL", "API Integrations"],
      posted: "Open",
    },
    {
      id: 4,
      title: "Sales & Account Executive",
      department: "sales",
      location: "Lagos / Abuja / Remote",
      type: "Full-time",
      experience: "1–3 years",
      description:
        "Onboard high-growth businesses onto Conecta's multi-channel Professional and Enterprise plans and manage client relationships.",
      requirements: ["B2B SaaS Sales", "Pipeline Management", "Client Demos", "Negotiation"],
      posted: "Open",
    },
  ]);

  useEffect(() => {
    fetch("/api/careers/roles")
      .then((res) => res.json())
      .then((json) => {
        if (json?.success && Array.isArray(json.data)) {
          setJobs(
            json.data.map((r: any) => ({
              id: r.id,
              title: r.title,
              department: r.department || "general",
              location: r.location || "Lagos, Nigeria / Remote",
              type: r.type || "Full-time",
              experience: r.experience || "1–3 years",
              description: r.description,
              requirements: Array.isArray(r.requirements) ? r.requirements : [],
              posted: "Open",
            }))
          );
        }
      })
      .catch(() => {
        // Keep default roles if API is temporarily unreachable
      });
  }, []);

  // Icon mapping for benefits
  const benefitIcons = [Heart, Zap, TrendingUp, Users, Globe, Briefcase];

  const filteredJobs =
    selectedDepartment === "all"
      ? jobs
      : jobs.filter((job) => job.department === selectedDepartment);

  return (
    <div className="pt-16">
      {/* Hero Section */}
      <section className="py-20 px-4 sm:px-6 lg:px-8 bg-gradient-to-br from-green-50 via-white to-blue-50">
        <div className="max-w-7xl mx-auto text-center">
          <div className="bg-green-100 p-4 rounded-full w-fit mx-auto mb-6">
            <Briefcase className="w-8 h-8 text-green-600" />
          </div>
          <h1 className="text-4xl md:text-6xl font-bold text-gray-900 mb-6">
            {t("careers.hero.title")}
            <span className="block bg-gradient-to-r from-green-600 to-blue-600 bg-clip-text text-transparent">
              {t("careers.hero.titleHighlight")}
            </span>
          </h1>
          <p className="text-xl text-gray-600 max-w-3xl mx-auto mb-8">
            {t("careers.hero.subtitle")}
          </p>

          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <a
              href="#careers"
              className="bg-green-500 text-white px-8 py-4 rounded-xl font-bold hover:bg-green-600 transition-all transform hover:scale-105 shadow-xl"
            >
              {t("careers.hero.buttons.viewPositions")}
            </a>
          </div>
        </div>
      </section>

      {/* Company Stats */}
      <section className="py-16 px-4 sm:px-6 lg:px-8 bg-white">
        <div className="max-w-7xl mx-auto">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-8 text-center">
            {stats.map((stat, index) => (
              <div key={index} className="bg-gray-50 p-6 rounded-xl">
                <div className="text-3xl font-bold text-green-600 mb-2">
                  {stat.number}
                </div>
                <div className="text-gray-600">{stat.label}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Open Positions */}
      <section id="careers" className="py-20 px-4 sm:px-6 lg:px-8 bg-gray-50">
        <div className="max-w-7xl mx-auto">
          <div className="text-center mb-12">
            <h2 className="text-3xl font-bold text-gray-900 mb-4">
              {t("careers.positions.heading")}
            </h2>
            <p className="text-xl text-gray-600">
              {t("careers.positions.subtitle")}
            </p>
          </div>

          {/* Department Filter */}
          <div className="flex flex-wrap justify-center gap-4 mb-12">
            {departments.map((dept) => (
              <button
                key={dept.id}
                onClick={() => setSelectedDepartment(dept.id)}
                className={`px-6 py-3 rounded-xl font-medium transition-all ${
                  selectedDepartment === dept.id
                    ? "bg-green-500 text-white shadow-lg"
                    : "bg-white text-gray-700 hover:bg-gray-100 shadow-md"
                }`}
              >
                {dept.name}
              </button>
            ))}
          </div>

          {/* Job Listings */}
          <div className="space-y-6">
            {filteredJobs.map((job) => (
              <div
                key={job.id}
                className="bg-white p-8 rounded-2xl shadow-lg hover:shadow-xl transition-all"
              >
                <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex-1">
                    <div className="flex items-center space-x-4 mb-4">
                      <h3 className="text-2xl font-bold text-gray-900">
                        {job.title}
                      </h3>
                      <span className="bg-green-100 text-green-800 px-3 py-1 rounded-full text-sm font-medium">
                        {job.department}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 text-gray-600 mb-4">
                      <div className="flex items-center space-x-2">
                        <MapPin className="w-4 h-4" />
                        <span>{job.location}</span>
                      </div>
                      <div className="flex items-center space-x-2">
                        <Clock className="w-4 h-4" />
                        <span>{job.type}</span>
                      </div>
                      <div className="flex items-center space-x-2">
                        <Users className="w-4 h-4" />
                        <span>{job.experience}</span>
                      </div>
                    </div>

                    <p className="text-gray-700 mb-4">{job.description}</p>

                    <div className="flex flex-wrap gap-2 mb-4">
                      {job.requirements.map((req, index) => (
                        <span
                          key={index}
                          className="bg-blue-100 text-blue-800 px-3 py-1 rounded-full text-sm"
                        >
                          {req}
                        </span>
                      ))}
                    </div>

                    <div className="text-sm text-gray-500">
                      Posted {job.posted}
                    </div>
                  </div>

                  <div className="mt-6 lg:mt-0 lg:ml-8">
                    <Link
                      href="/contact"
                      className="w-fit lg:w-auto bg-green-500 text-white px-8 py-3 rounded-lg hover:bg-green-600 transition-all flex items-center justify-center group"
                    >
                      {t("careers.positions.applyButton")}
                      <ArrowRight className="w-4 h-4 ml-2 group-hover:translate-x-1 transition-transform" />
                    </Link>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {filteredJobs.length === 0 && (
            <div className="text-center py-12">
              <Search className="w-16 h-16 text-gray-300 mx-auto mb-4" />
              <h3 className="text-xl font-semibold text-gray-600 mb-2">
                {t("careers.positions.noResults.title")}
              </h3>
              <p className="text-gray-500">
                {t("careers.positions.noResults.description")}
              </p>
            </div>
          )}
        </div>
      </section>

      {/* Benefits */}
      <section className="py-20 px-4 sm:px-6 lg:px-8 bg-white">
        <div className="max-w-7xl mx-auto">
          <div className="text-center mb-16">
            <h2 className="text-3xl font-bold text-gray-900 mb-4">
              {t("careers.benefits.heading")}
            </h2>
            <p className="text-xl text-gray-600">
              {t("careers.benefits.subtitle")}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
            {benefits.map((benefit, index) => {
              const Icon = benefitIcons[index];
              return (
                <div
                  key={index}
                  className="bg-gray-50 p-6 rounded-xl hover:bg-gray-100 transition-colors"
                >
                  <div className="bg-green-100 p-3 rounded-lg w-fit mb-4">
                    <Icon className="w-6 h-6 text-green-600" />
                  </div>
                  <h3 className="text-lg font-bold text-gray-900 mb-2">
                    {benefit.title}
                  </h3>
                  <p className="text-gray-600">{benefit.description}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Company Values */}
      <section className="py-20 px-4 sm:px-6 lg:px-8 bg-gray-50">
        <div className="max-w-7xl mx-auto">
          <div className="text-center mb-16">
            <h2 className="text-3xl font-bold text-gray-900 mb-4">
              {t("careers.values.heading")}
            </h2>
            <p className="text-xl text-gray-600">
              {t("careers.values.subtitle")}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            {values.map((value, index) => (
              <div key={index} className="bg-white p-8 rounded-xl shadow-lg">
                <h3 className="text-xl font-bold text-gray-900 mb-3">
                  {value.title}
                </h3>
                <p className="text-gray-600">{value.description}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA Section */}
      <section className="py-20 px-4 sm:px-6 lg:px-8 bg-gradient-to-r from-green-600 to-blue-600">
        <div className="max-w-4xl mx-auto text-center">
          <h2 className="text-3xl font-bold text-white mb-4">
            {t("careers.cta.heading")}
          </h2>
          <p className="text-xl text-white/90 mb-8">
            {t("careers.cta.subtitle")}
          </p>
          <Link
            href="/contact"
            className="bg-white text-green-600 px-8 py-4 rounded-xl font-bold hover:bg-gray-100 transition-all transform hover:scale-105 shadow-xl"
          >
            {t("careers.cta.button")}
          </Link>
        </div>
      </section>
    </div>
  );
};

export default Careers;
