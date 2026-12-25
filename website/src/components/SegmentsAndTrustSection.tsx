import { useState } from 'react';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  ChevronDown,
  Download,
  Lock,
  Package,
  ShieldCheck,
  Sparkles,
  Store,
  Warehouse,
} from 'lucide-react';
import { useSiteCopy } from '../lib/i18n';
import { MAGIDA_LINKS } from '../lib/links';
import merchantImg from '../assets/generated/african-merchant-hero.webp';

interface SegmentsAndTrustProps {
  onOpenDemo: () => void;
}

export function SegmentsAndTrustSection({ onOpenDemo }: SegmentsAndTrustProps) {
  const { copy } = useSiteCopy();
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  const segmentIcons = [Store, Warehouse, Building2, Package];

  return (
    <div className="bg-alabaster-100 text-ink-950">
      {/* =====================================================================
          TARGET COMMERCE SEGMENTS
         ===================================================================== */}
      <section className="py-20 sm:py-24">
        <div className="mx-auto max-w-7xl px-5 sm:px-6 lg:px-8 space-y-12">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-end">
            <div className="lg:col-span-7 space-y-4">
              <span className="eyebrow-light">{copy.segments.eyebrow}</span>
              <h2 className="font-display font-extrabold text-[clamp(2rem,4.2vw,3.6rem)] leading-[1.04] tracking-[-0.035em] text-ink-950">
                {copy.segments.title}
              </h2>
              <p className="text-base sm:text-lg text-ink-600 leading-relaxed max-w-2xl">
                {copy.segments.subtitle}
              </p>
            </div>
            <div className="lg:col-span-5 flex lg:justify-end">
              <div className="inline-flex items-center gap-3.5 rounded-3xl bg-white border border-ink-950/10 p-2.5 pr-5 shadow-sm">
                <img
                  src={merchantImg}
                  alt="African retail business leader"
                  className="h-14 w-14 rounded-2xl object-cover object-top shrink-0"
                  loading="lazy"
                />
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-wider text-magida-red font-semibold">
                    RETAIL · WHOLESALE · MULTI-BRANCH
                  </div>
                  <div className="text-xs font-semibold text-ink-950 mt-0.5">
                    Cameroon · CEMAC · Africa & Beyond
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
            {copy.segments.cards.map((card, i) => {
              const Icon = segmentIcons[i] || Store;
              return (
                <div
                  key={card.title}
                  className="editorial-card rounded-3xl p-6 flex flex-col justify-between gap-5 hover:border-magida-orange/45 transition-all"
                >
                  <div className="space-y-3">
                    <span className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-obsidian-950 text-magida-orange-glow">
                      <Icon size={19} />
                    </span>
                    <div>
                      <h3 className="font-display font-bold text-lg text-ink-950 leading-snug">
                        {card.title}
                      </h3>
                      <p className="mt-1 text-xs font-medium text-magida-red">{card.subtitle}</p>
                    </div>
                  </div>
                  <ul className="space-y-2 pt-3 border-t border-ink-950/[0.07]">
                    {card.capabilities.map((cap, j) => (
                      <li key={j} className="flex items-start gap-2 text-xs text-ink-800 leading-relaxed">
                        <CheckCircle2 size={14} className="text-magida-orange-deep shrink-0 mt-0.5" />
                        <span>{cap}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* =====================================================================
          SECURITY & ARCHITECTURAL TRUST STRIP
         ===================================================================== */}
      <section className="py-12">
        <div className="mx-auto max-w-7xl px-5 sm:px-6 lg:px-8">
          <div className="rounded-[2.25rem] bg-obsidian-950 text-white p-7 sm:p-10 lg:p-12 relative overflow-hidden">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -top-28 -right-24 h-72 w-72 rounded-full blur-3xl opacity-35"
              style={{ background: 'radial-gradient(circle, #D91E2A 0%, #FF7A1A 55%, transparent 75%)' }}
            />
            <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              <div className="lg:col-span-4 space-y-3.5">
                <span className="eyebrow-dark">
                  <ShieldCheck size={12} />
                  {copy.trust.eyebrow}
                </span>
                <h2 className="font-display font-extrabold text-2xl sm:text-3xl leading-tight text-white">
                  {copy.trust.title}
                </h2>
                <p className="text-sm text-white/60 leading-relaxed">{copy.trust.subtitle}</p>
              </div>

              <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-4">
                {copy.trust.items.map((item) => (
                  <div
                    key={item.title}
                    className="rounded-2xl bg-white/[0.04] border border-white/10 p-5 space-y-2"
                  >
                    <div className="flex items-center gap-2 text-sm font-bold text-white">
                      <Lock size={14} className="text-magida-orange-glow shrink-0" />
                      <span>{item.title}</span>
                    </div>
                    <p className="text-xs leading-relaxed text-white/60">{item.body}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* =====================================================================
          HONEST PRODUCT-LED ACCESS PATHS (NO INVENTED PRICING)
         ===================================================================== */}
      <section id="start" className="py-20 sm:py-24">
        <div className="mx-auto max-w-7xl px-5 sm:px-6 lg:px-8 space-y-12">
          <div className="max-w-3xl space-y-4">
            <span className="eyebrow-light">{copy.access.eyebrow}</span>
            <h2 className="font-display font-extrabold text-[clamp(2rem,4.2vw,3.6rem)] leading-[1.04] tracking-[-0.035em] text-ink-950">
              {copy.access.title}
            </h2>
            <p className="text-base sm:text-lg text-ink-600 leading-relaxed max-w-2xl">
              {copy.access.subtitle}
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {copy.access.paths.map((p) => {
              const isFeatured = Boolean(p.featured);
              return (
                <div
                  key={p.title}
                  className={`rounded-[2rem] p-7 sm:p-8 flex flex-col justify-between gap-7 ${
                    isFeatured
                      ? 'bg-obsidian-950 text-white border border-magida-orange/45 shadow-ember-glow'
                      : 'editorial-card text-ink-950'
                  }`}
                >
                  <div className="space-y-4">
                    <span
                      className={`inline-block rounded-full px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-widest ${
                        isFeatured
                          ? 'bg-gradient-to-r from-magida-red to-magida-orange text-white'
                          : 'bg-alabaster-150 text-magida-red'
                      }`}
                    >
                      {p.badge}
                    </span>
                    <h3 className="font-display font-bold text-2xl leading-tight">{p.title}</h3>
                    <p className={`text-sm leading-relaxed ${isFeatured ? 'text-white/65' : 'text-ink-600'}`}>
                      {p.desc}
                    </p>
                    <ul className="space-y-2.5 pt-2">
                      {p.bullets.map((b, i) => (
                        <li
                          key={i}
                          className={`flex items-start gap-2.5 text-xs sm:text-[13px] ${
                            isFeatured ? 'text-white/85' : 'text-ink-800'
                          }`}
                        >
                          <CheckCircle2
                            size={15}
                            className={`shrink-0 mt-0.5 ${
                              isFeatured ? 'text-magida-orange-glow' : 'text-magida-red'
                            }`}
                          />
                          <span>{b}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-2.5">
                    {p.kind === 'guest' && (
                      <a
                        href={MAGIDA_LINKS.welcome}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="magida-cta-secondary-light w-full text-sm"
                      >
                        <Sparkles size={15} className="text-magida-red" />
                        <span>{p.cta}</span>
                      </a>
                    )}
                    {p.kind === 'setup' && (
                      <a
                        href={MAGIDA_LINKS.setup}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="magida-cta-primary w-full text-sm"
                      >
                        <span>{p.cta}</span>
                        <ArrowRight size={15} />
                      </a>
                    )}
                    {p.kind === 'demo' && (
                      <div className="space-y-2">
                        <button
                          type="button"
                          onClick={onOpenDemo}
                          className="magida-cta-secondary-light w-full text-sm"
                        >
                          <span>{p.cta}</span>
                          <ArrowRight size={15} />
                        </button>
                        <a
                          href={MAGIDA_LINKS.download}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center justify-center gap-1.5 py-2 text-xs font-semibold text-magida-red hover:underline"
                        >
                          <Download size={13} />
                          <span>{copy.hero.ctaApk}</span>
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* =====================================================================
          ACCORDION FAQ
         ===================================================================== */}
      <section id="faq" className="pb-24 sm:pb-32 pt-8">
        <div className="mx-auto max-w-4xl px-5 sm:px-6 lg:px-8 space-y-10">
          <div className="space-y-3 text-center">
            <span className="eyebrow-light">{copy.faq.eyebrow}</span>
            <h2 className="font-display font-extrabold text-3xl sm:text-4xl text-ink-950">
              {copy.faq.title}
            </h2>
          </div>

          <div className="space-y-3">
            {copy.faq.items.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div
                  key={item.q}
                  className="editorial-card rounded-3xl overflow-hidden transition-all"
                >
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    aria-expanded={isOpen}
                    className="w-full flex items-center justify-between gap-4 px-6 py-5 text-left"
                  >
                    <span className="font-display font-bold text-base sm:text-lg text-ink-950">
                      {item.q}
                    </span>
                    <ChevronDown
                      size={18}
                      className={`shrink-0 text-magida-red transition-transform duration-300 ${
                        isOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-6 pb-6 pt-4 text-sm leading-relaxed text-ink-600 border-t border-ink-950/[0.06]">
                      {item.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
