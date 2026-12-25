import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  Cpu,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  ArrowRight,
} from 'lucide-react';
import { useSiteCopy } from '../lib/i18n';
import chaosImg from '../assets/generated/story-chaos-retail.webp';
import monolithImg from '../assets/generated/agent-core-monolith.webp';
import merchantImg from '../assets/generated/african-merchant-hero.webp';

gsap.registerPlugin(ScrollTrigger);

/**
 * THE RAILWAYSCROLL 4-SCENE CINEMATIC STORYTELLING ENGINE
 *
 * Implements a scroll-scrubbed vertical luminous narrative rail (MAGIDA Red -> Sun Orange)
 * synchronized via GSAP ScrollTrigger with a sticky right-hand visual theater on desktop
 * and crisp chapter visual reveals on mobile.
 *
 * Scenes:
 *   01 — The Chaos (Fragmented counter reality)
 *   02 — The Intelligence (Unified MAGIDA Business Brain)
 *   03 — The Agent (Autonomous SQL & Voice execution)
 *   04 — The Transformation (Calm control & multi-store clarity)
 */
export function StorySection() {
  const { copy } = useSiteCopy();
  const wrapperRef = useRef<HTMLElement | null>(null);
  const railBeamRef = useRef<HTMLDivElement | null>(null);
  const [activeScene, setActiveScene] = useState(0);
  const [railPct, setRailPct] = useState(0);

  useEffect(() => {
    const root = wrapperRef.current;
    if (!root) return;

    const ctx = gsap.context(() => {
      // Continuous RailwayScroll plasma beam scrubbed smoothly to scroll
      ScrollTrigger.create({
        trigger: '.story-rail-container',
        start: 'top 55%',
        end: 'bottom 65%',
        scrub: 0.35,
        onUpdate: (self) => {
          setRailPct(self.progress);
          if (railBeamRef.current) {
            railBeamRef.current.style.transform = `scaleY(${Math.max(0.04, self.progress)})`;
          }
        },
      });

      // Individual chapter activation triggers
      const chapters = gsap.utils.toArray<HTMLElement>('.story-chapter-trigger');
      chapters.forEach((chapter, idx) => {
        ScrollTrigger.create({
          trigger: chapter,
          start: 'top 52%',
          end: 'bottom 48%',
          onEnter: () => setActiveScene(idx),
          onEnterBack: () => setActiveScene(idx),
        });
      });
    }, root);

    return () => ctx.revert();
  }, []);

  const sceneVisual = (idx: number) => {
    if (idx === 0) {
      return (
        <div className="relative h-full w-full overflow-hidden rounded-[2rem] border border-white/10 bg-obsidian-850">
          <img
            src={chaosImg}
            alt="Fragmented manual store ledgers and paper invoices"
            className="h-full w-full object-cover opacity-70 scale-[1.03] transition-transform duration-700"
            loading="lazy"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-obsidian-950 via-obsidian-900/55 to-obsidian-900/30" />

          {/* Controlled drifting operational pain cards */}
          <div className="absolute inset-0 p-5 sm:p-7 flex flex-col justify-end gap-3">
            <div className="inline-flex w-fit items-center gap-2 rounded-full bg-magida-red/25 border border-magida-red/40 px-3 py-1 font-mono text-[10px] uppercase tracking-widest text-rose-200 backdrop-blur-sm">
              <AlertTriangle size={12} />
              <span>{copy.story.sceneBadges[0]}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {copy.story.chaosItems.map((item, i) => (
                <div
                  key={i}
                  className="rounded-2xl bg-obsidian-900/90 border border-white/15 p-3.5 backdrop-blur-md transition-transform duration-500"
                  style={{
                    transform: `rotate(${i % 2 === 0 ? -0.9 : 0.9}deg)`,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-white">{item.title}</span>
                    <span className="rounded-full bg-magida-red/20 border border-magida-red/35 px-2 py-0.5 font-mono text-[9px] uppercase text-rose-300">
                      {item.status}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-white/60">{item.detail}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      );
    }

    if (idx === 1) {
      return (
        <div className="relative h-full w-full overflow-hidden rounded-[2rem] border border-magida-orange/25 bg-obsidian-850 p-6 sm:p-8 flex flex-col justify-between">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 -right-24 h-72 w-72 rounded-full blur-3xl opacity-45"
            style={{ background: 'radial-gradient(circle, #FF7A1A 0%, #D91E2A 55%, transparent 75%)' }}
          />
          <div className="relative z-10 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 rounded-full bg-magida-orange/15 border border-magida-orange/35 px-3 py-1 font-mono text-[10px] uppercase tracking-widest text-magida-orange-glow">
              <Brain size={12} />
              <span>{copy.story.sceneBadges[1]}</span>
            </span>
            <span className="font-mono text-[10px] text-emerald-400">SQL · DETERMINISTIC</span>
          </div>

          {/* Live Data Convergence Schematic */}
          <div className="relative z-10 my-5 rounded-2xl border border-white/10 bg-obsidian-950/75 p-4 sm:p-5">
            <svg viewBox="0 0 420 185" className="w-full h-auto" aria-label="MAGIDA unified data flow">
              <defs>
                <linearGradient id="story-flow" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#D91E2A" />
                  <stop offset="55%" stopColor="#FF7A1A" />
                  <stop offset="100%" stopColor="#FFD28A" />
                </linearGradient>
              </defs>
              {/* Signal paths converging from operational sources into the intelligence hub */}
              <path d="M 96 34 C 160 34, 165 92, 210 92" fill="none" stroke="url(#story-flow)" strokeWidth="2" strokeOpacity="0.85" />
              <path d="M 96 74 C 155 74, 165 92, 210 92" fill="none" stroke="url(#story-flow)" strokeWidth="2" strokeOpacity="0.7" />
              <path d="M 96 114 C 155 114, 165 92, 210 92" fill="none" stroke="url(#story-flow)" strokeWidth="2" strokeOpacity="0.7" />
              <path d="M 96 154 C 160 154, 165 92, 210 92" fill="none" stroke="url(#story-flow)" strokeWidth="2" strokeOpacity="0.85" />
              <path d="M 250 92 L 315 54" fill="none" stroke="#FF9E3D" strokeWidth="1.8" strokeDasharray="4 3" />
              <path d="M 250 92 L 315 130" fill="none" stroke="#FF7A1A" strokeWidth="1.8" strokeDasharray="4 3" />

              {/* Left Operational Inputs */}
              {[
                { y: 20, label: 'POS Sales' },
                { y: 60, label: 'Stock Ledger' },
                { y: 100, label: 'Suppliers' },
                { y: 140, label: 'Dues & Costs' },
              ].map((node) => (
                <g key={node.label}>
                  <rect x="8" y={node.y} width="88" height="28" rx="8" fill="#171412" stroke="rgba(255,255,255,0.14)" />
                  <text x="52" y={node.y + 17} textAnchor="middle" fill="#F5EFEA" fontSize="10" fontFamily="Inter, sans-serif" fontWeight="600">
                    {node.label}
                  </text>
                </g>
              ))}

              {/* Central MAGIDA Core */}
              <rect x="196" y="64" width="60" height="56" rx="16" fill="url(#story-flow)" />
              <text x="226" y="89" textAnchor="middle" fill="#FFFFFF" fontSize="9.5" fontFamily="JetBrains Mono, monospace" fontWeight="700">
                MAGIDA
              </text>
              <text x="226" y="103" textAnchor="middle" fill="#FFF3E5" fontSize="8" fontFamily="JetBrains Mono, monospace">
                BRAIN
              </text>

              {/* Right Verified Outputs */}
              <g>
                <rect x="315" y="34" width="98" height="38" rx="10" fill="#181412" stroke="rgba(255,122,26,0.45)" />
                <text x="364" y="51" textAnchor="middle" fill="#FFB067" fontSize="9" fontFamily="JetBrains Mono, monospace" fontWeight="600">
                  FORECASTS
                </text>
                <text x="364" y="63" textAnchor="middle" fill="#FFFFFF" fontSize="9" fontFamily="Inter, sans-serif">
                  7 / 30 / 90d
                </text>
              </g>
              <g>
                <rect x="315" y="112" width="98" height="38" rx="10" fill="#181412" stroke="rgba(217,30,42,0.45)" />
                <text x="364" y="129" textAnchor="middle" fill="#FF8C94" fontSize="9" fontFamily="JetBrains Mono, monospace" fontWeight="600">
                  PROFIT & Z
                </text>
                <text x="364" y="141" textAnchor="middle" fill="#FFFFFF" fontSize="9" fontFamily="Inter, sans-serif">
                  Live COGS
                </text>
              </g>
            </svg>
          </div>

          {/* Grounded Architecture Readout */}
          <div className="relative z-10 grid grid-cols-3 gap-2.5">
            {copy.story.intelMetrics.map((m, i) => (
              <div key={i} className="rounded-2xl bg-white/[0.04] border border-white/10 p-3">
                <div className="font-mono text-[9px] uppercase tracking-wider text-white/45">{m.label}</div>
                <div className="mt-1 font-display font-bold text-sm text-white">{m.value}</div>
                <div className="mt-0.5 font-mono text-[10px] text-magida-orange-glow">{m.delta}</div>
              </div>
            ))}
          </div>
        </div>
      );
    }

    if (idx === 2) {
      return (
        <div className="relative h-full w-full overflow-hidden rounded-[2rem] border border-magida-orange/30 bg-obsidian-950">
          <img
            src={monolithImg}
            alt="MAGIDA Autonomous AI Agent Monolith Core"
            className="h-full w-full object-cover opacity-80"
            loading="lazy"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-obsidian-950 via-obsidian-950/60 to-obsidian-950/20" />
          <div className="absolute inset-0 p-6 sm:p-7 flex flex-col justify-between">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-2 rounded-full bg-obsidian-900/85 border border-magida-orange/40 px-3 py-1 font-mono text-[10px] uppercase tracking-widest text-magida-orange-glow backdrop-blur-md">
                <Cpu size={12} />
                <span>{copy.story.sceneBadges[2]}</span>
              </span>
              <span className="rounded-full bg-emerald-500/15 border border-emerald-400/35 px-2.5 py-0.5 font-mono text-[10px] text-emerald-300">
                14 PACKS · 70+ TOOLS
              </span>
            </div>

            <div className="space-y-3">
              <div className="obsidian-glass rounded-2xl p-4">
                <div className="font-mono text-[10px] uppercase tracking-wider text-magida-orange-glow">
                  VOICE / NATURAL INSTRUCTION
                </div>
                <p className="mt-1.5 text-sm font-medium text-white">
                  “{copy.agent.playbooks[0].prompt}”
                </p>
              </div>

              <div className="obsidian-glass rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1.5 font-mono text-white/75">
                    <Sparkles size={12} className="text-magida-orange" />
                    build_replenishment_plan()
                  </span>
                  <span className="font-mono text-[10px] text-emerald-400">VERIFIED SQL</span>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-xl bg-magida-red/15 border border-magida-red/35 px-3 py-2 text-[11px] text-rose-100">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck size={13} className="text-magida-orange-glow shrink-0" />
                    <span>JWT Confirmation Required Before Commit</span>
                  </span>
                  <ArrowRight size={13} className="shrink-0" />
                </div>
              </div>
            </div>
          </div>
        </div>
      );
    }

    // Scene 04 — Transformation
    return (
      <div className="relative h-full w-full overflow-hidden rounded-[2rem] border border-alabaster-300/30 bg-alabaster-100 text-ink-950">
        <div className="grid h-full grid-cols-1 sm:grid-cols-12">
          <div className="sm:col-span-5 relative min-h-[210px] sm:min-h-full overflow-hidden">
            <img
              src={merchantImg}
              alt="Modern African business owner running intelligent commerce with MAGIDA"
              className="h-full w-full object-cover object-top"
              loading="lazy"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-obsidian-950/70 via-transparent to-transparent" />
            <div className="absolute bottom-4 left-4 right-4">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-magida-red shadow-md">
                <TrendingUp size={12} />
                <span>{copy.story.sceneBadges[3]}</span>
              </span>
            </div>
          </div>

          <div className="sm:col-span-7 p-5 sm:p-6 flex flex-col justify-between bg-alabaster-50">
            <div className="grid grid-cols-2 gap-2 pb-3 border-b border-ink-950/10 text-[10px] font-mono uppercase tracking-wider">
              <span className="text-ink-400">{copy.story.transformBeforeTitle}</span>
              <span className="text-magida-red font-bold">{copy.story.transformAfterTitle}</span>
            </div>

            <div className="my-3 space-y-2.5">
              {copy.story.transformRows.map((row, i) => (
                <div key={i} className="grid grid-cols-2 gap-2.5 items-start rounded-xl bg-alabaster-100 p-2.5 border border-ink-950/[0.06]">
                  <p className="text-[11px] leading-snug text-ink-600 line-through decoration-magida-red/40">
                    {row.before}
                  </p>
                  <p className="text-[11px] leading-snug font-semibold text-ink-950 flex items-start gap-1.5">
                    <CheckCircle2 size={13} className="text-magida-orange-deep shrink-0 mt-0.5" />
                    <span>{row.after}</span>
                  </p>
                </div>
              ))}
            </div>

            <div className="font-mono text-[10px] uppercase tracking-widest text-ink-400">
              {copy.story.sceneWatermark}
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <section
      id="story"
      ref={wrapperRef}
      className="relative bg-obsidian-900 text-white py-24 sm:py-32"
    >
      {/* Top hairline separator */}
      <div
        aria-hidden="true"
        className="mx-auto max-w-7xl px-5 sm:px-6 lg:px-8 mb-16 sm:mb-20"
      >
        <div className="h-px w-full bg-gradient-to-r from-transparent via-white/15 to-transparent" />
      </div>

      <div className="mx-auto max-w-7xl px-5 sm:px-6 lg:px-8">
        {/* Section Intro */}
        <div className="max-w-3xl mb-16 sm:mb-24 space-y-5">
          <span className="eyebrow-dark">{copy.story.eyebrow}</span>
          <h2 className="font-display font-extrabold text-[clamp(2.1rem,4.5vw,3.9rem)] leading-[1.03] tracking-[-0.035em] text-white">
            {copy.story.title}
          </h2>
          <p className="text-base sm:text-lg text-white/65 leading-relaxed max-w-2xl">
            {copy.story.subtitle}
          </p>
        </div>

        {/* RailwayScroll 2-Column Sticky Narrative Grid */}
        <div className="story-rail-container relative grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
          {/* Left Column: Luminous Vertical RailwayScroll Track + 4 Chapters */}
          <div className="lg:col-span-5 relative pl-8 sm:pl-11">
            {/* Fixed Background Rail */}
            <div
              aria-hidden="true"
              className="absolute left-3 sm:left-4 top-2 bottom-2 w-[2px] rounded-full bg-white/10 overflow-hidden"
            >
              {/* Scroll-scrubbed MAGIDA Red -> Sun Orange Plasma Beam */}
              <div
                ref={railBeamRef}
                className="rail-beam w-full h-full origin-top"
                style={{ transform: `scaleY(${Math.max(0.04, railPct)})` }}
              />
            </div>

            <div className="space-y-16 lg:space-y-28">
              {copy.story.scenes.map((scene, idx) => {
                const isActive = activeScene === idx;
                const isPast = activeScene > idx;
                return (
                  <article
                    key={scene.num}
                    onClick={() => setActiveScene(idx)}
                    className={`story-chapter-trigger relative cursor-pointer transition-opacity duration-500 ${
                      isActive ? 'opacity-100' : 'opacity-45 hover:opacity-80'
                    }`}
                  >
                    {/* Magnetic Rail Milestone Node */}
                    <span
                      aria-hidden="true"
                      className={`absolute -left-[29px] sm:-left-[37px] top-1.5 flex h-5 w-5 items-center justify-center rounded-full border transition-all duration-300 ${
                        isActive
                          ? 'scale-110 border-magida-orange bg-gradient-to-br from-magida-red to-magida-orange shadow-[0_0_20px_rgba(255,122,26,0.9)]'
                          : isPast
                            ? 'border-magida-orange/60 bg-magida-orange/30'
                            : 'border-white/25 bg-obsidian-900'
                      }`}
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-white" />
                    </span>

                    <div className="space-y-4">
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-xs font-bold text-magida-orange-glow">
                          {scene.num}
                        </span>
                        <span className="h-px w-6 bg-white/20" />
                        <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-white/60">
                          {scene.tag}
                        </span>
                      </div>

                      <h3 className="font-display font-bold text-2xl sm:text-3xl leading-[1.12] text-white">
                        {scene.title}
                      </h3>

                      <p className="text-sm sm:text-[15px] leading-relaxed text-white/65">
                        {scene.body}
                      </p>

                      <ul className="space-y-2 pt-1">
                        {scene.highlights.map((h, i) => (
                          <li key={i} className="flex items-start gap-2.5 text-xs sm:text-[13px] text-white/80">
                            <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-gradient-to-r from-magida-red to-magida-orange shrink-0" />
                            <span>{h}</span>
                          </li>
                        ))}
                      </ul>

                      {/* Inline visual card on mobile / tablet (< lg) so touch experience is seamless */}
                      <div className="lg:hidden pt-4 h-[370px] sm:h-[400px]">
                        {sceneVisual(idx)}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>

          {/* Right Column: Desktop Sticky Cinematic Stage */}
          <div className="hidden lg:block lg:col-span-7 sticky top-28">
            <div className="relative h-[540px] w-full">
              {[0, 1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  aria-hidden={activeScene !== idx}
                  className={`absolute inset-0 transition-all duration-700 ease-out ${
                    activeScene === idx
                      ? 'opacity-100 translate-y-0 scale-100 pointer-events-auto z-20'
                      : activeScene > idx
                        ? 'opacity-0 -translate-y-6 scale-[0.97] pointer-events-none z-10'
                        : 'opacity-0 translate-y-6 scale-[0.97] pointer-events-none z-10'
                  }`}
                >
                  {sceneVisual(idx)}
                </div>
              ))}
            </div>

            {/* Scene Progress Dots beneath the sticky stage */}
            <div className="mt-5 flex items-center justify-between px-2">
              <div className="flex items-center gap-2">
                {copy.story.scenes.map((s, idx) => (
                  <button
                    key={s.num}
                    type="button"
                    onClick={() => setActiveScene(idx)}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-mono text-[10px] uppercase tracking-wider transition-all ${
                      activeScene === idx
                        ? 'bg-gradient-to-r from-magida-red to-magida-orange text-white shadow-sm'
                        : 'bg-white/[0.05] text-white/45 hover:text-white/80'
                    }`}
                  >
                    <span>{s.num}</span>
                    <span className="hidden xl:inline">{s.tag}</span>
                  </button>
                ))}
              </div>
              <span className="font-mono text-[10px] text-white/35 tabular">
                {Math.round(railPct * 100)}%
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Seamless Curved Gradient Transition into Warm Alabaster Product Showcase */}
      <div
        aria-hidden="true"
        className="pointer-events-none mt-24 h-28 w-full bg-gradient-to-b from-obsidian-900 via-[#2a1d17] to-alabaster-100"
      />
    </section>
  );
}
