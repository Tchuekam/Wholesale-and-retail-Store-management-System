import { Suspense, lazy, useEffect, useRef } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { ArrowRight, ArrowDown, Download, Sparkles, WifiOff, Cpu, Layers } from 'lucide-react';
import { useSiteCopy } from '../lib/i18n';
import { MAGIDA_LINKS } from '../lib/links';
import heroBackdrop from '../assets/generated/hero-ecosystem-backdrop.webp';

const EcosystemCanvas3D = lazy(() =>
  import('./EcosystemCanvas3D').then((m) => ({ default: m.EcosystemCanvas3D }))
);

gsap.registerPlugin(ScrollTrigger);

export function HeroSection() {
  const { copy } = useSiteCopy();
  const sectionRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const magneticBtnRef = useRef<HTMLAnchorElement | null>(null);
  const scrollProgressRef = useRef(0);

  // Subtle entrance choreography + scroll-linked 3D progress
  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;

    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const ctx = gsap.context(() => {
      if (!prefersReduced) {
        gsap.from('.hero-stagger', {
          y: 28,
          opacity: 0,
          duration: 0.95,
          stagger: 0.09,
          ease: 'power3.out',
          clearProps: 'transform',
        });
      }

      ScrollTrigger.create({
        trigger: el,
        start: 'top top',
        end: 'bottom top',
        scrub: true,
        onUpdate: (self) => {
          scrollProgressRef.current = self.progress;
        },
      });
    }, el);

    return () => ctx.revert();
  }, []);

  // Subtle magnetic pull on primary CTA (fine pointers only)
  useEffect(() => {
    const btn = magneticBtnRef.current;
    if (!btn) return;
    if (!window.matchMedia('(pointer: fine)').matches) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const onMove = (e: MouseEvent) => {
      const rect = btn.getBoundingClientRect();
      const dx = (e.clientX - (rect.left + rect.width / 2)) * 0.14;
      const dy = (e.clientY - (rect.top + rect.height / 2)) * 0.18;
      btn.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
    };
    const onLeave = () => {
      btn.style.transform = 'translate3d(0, 0, 0)';
    };

    btn.addEventListener('mousemove', onMove);
    btn.addEventListener('mouseleave', onLeave);
    return () => {
      btn.removeEventListener('mousemove', onMove);
      btn.removeEventListener('mouseleave', onLeave);
    };
  }, []);

  return (
    <section
      id="top"
      ref={sectionRef}
      className="relative min-h-screen flex flex-col justify-between overflow-hidden bg-obsidian-900 pt-24 pb-10 sm:pt-28 sm:pb-14"
    >
      {/* Atmospheric Bespoke Generated Studio Backdrop */}
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        <img
          src={heroBackdrop}
          alt=""
          className="h-full w-full object-cover object-right opacity-75 mix-blend-screen"
          loading="eager"
          fetchPriority="high"
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse 68% 60% at 72% 45%, rgba(255, 122, 26, 0.17) 0%, rgba(217, 30, 42, 0.10) 42%, rgba(9, 8, 7, 0.92) 82%)',
          }}
        />
        <div
          className="absolute inset-x-0 bottom-0 h-44"
          style={{
            background: 'linear-gradient(180deg, transparent 0%, #090807 100%)',
          }}
        />
        <div className="absolute inset-0 arch-grid-dark opacity-50" />
      </div>

      {/* Main Split Stage: Editorial Story Left × Live Interactive 3D Ecosystem Right */}
      <div
        ref={contentRef}
        className="relative z-10 mx-auto w-full max-w-7xl px-5 sm:px-6 lg:px-8 flex-1 flex items-center"
      >
        <div className="grid w-full grid-cols-1 lg:grid-cols-12 items-center gap-10 lg:gap-6 py-8 lg:py-12">
          {/* Left Editorial Column */}
          <div className="lg:col-span-7 space-y-7">
            <div className="hero-stagger">
              <span className="eyebrow-dark">
                <span className="h-1.5 w-1.5 rounded-full bg-magida-orange shadow-[0_0_10px_#FF7A1A]" />
                {copy.hero.eyebrow}
              </span>
            </div>

            <h1 className="hero-stagger font-display font-extrabold tracking-[-0.038em] leading-[0.98] text-[clamp(2.6rem,5.9vw,5.4rem)] text-white">
              <span className="block">{copy.hero.headlineLine1}</span>
              <span className="block magida-gradient-text pb-1">{copy.hero.headlineLine2}</span>
            </h1>

            <p className="hero-stagger max-w-xl text-base sm:text-lg leading-relaxed text-white/70 font-normal">
              {copy.hero.subheadline}
            </p>

            {/* Primary & Secondary CTAs */}
            <div className="hero-stagger flex flex-wrap items-center gap-3.5 pt-1">
              <a
                ref={magneticBtnRef}
                href={MAGIDA_LINKS.welcome}
                target="_blank"
                rel="noopener noreferrer"
                className="magida-cta-primary"
              >
                <Sparkles size={16} />
                <span>{copy.hero.ctaPrimary}</span>
                <ArrowRight size={16} />
              </a>

              <a
                href={MAGIDA_LINKS.setup}
                target="_blank"
                rel="noopener noreferrer"
                className="magida-cta-secondary-dark"
              >
                <span>{copy.hero.ctaSecondary}</span>
              </a>

              <a
                href={MAGIDA_LINKS.download}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium text-white/65 hover:text-magida-orange-glow transition-colors"
              >
                <Download size={15} />
                <span>{copy.hero.ctaApk}</span>
              </a>
            </div>

            {/* Quiet Real-Architecture Signal Pills */}
            <div className="hero-stagger flex flex-wrap items-center gap-x-6 gap-y-2.5 pt-2 text-xs text-white/50">
              <span className="inline-flex items-center gap-2">
                <WifiOff size={13} className="text-magida-orange" />
                <span>IndexedDB Offline-First</span>
              </span>
              <span className="inline-flex items-center gap-2">
                <Cpu size={13} className="text-magida-red-ember" />
                <span>Voice & SQL AI Operator</span>
              </span>
              <span className="inline-flex items-center gap-2">
                <Layers size={13} className="text-magida-orange-glow" />
                <span>MTN MoMo · Orange Money · Mercy Pay</span>
              </span>
            </div>
          </div>

          {/* Right Live 3D MAGIDA Ecosystem Stage */}
          <div className="lg:col-span-5 relative flex flex-col items-center justify-center">
            <div className="relative w-full max-w-[520px] aspect-square">
              {/* Warm ambient back-halo */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-8 rounded-full blur-3xl opacity-55"
                style={{
                  background:
                    'radial-gradient(circle, rgba(255,122,26,0.34) 0%, rgba(217,30,42,0.22) 48%, transparent 74%)',
                }}
              />

              {/* Three.js Interactive Ecosystem (deferred chunk for fast LCP) */}
              <Suspense
                fallback={
                  <div className="relative z-10 h-full w-full flex items-center justify-center">
                    <div className="h-44 w-44 rounded-full bg-gradient-to-tr from-magida-red/30 via-magida-orange/25 to-transparent blur-2xl" />
                  </div>
                }
              >
                <EcosystemCanvas3D
                  scrollProgressRef={scrollProgressRef}
                  className="relative z-10 h-full w-full"
                />
              </Suspense>

              {/* Architectural Spatial HUD Callouts anchored cleanly around the 3D core */}
              <div className="pointer-events-none absolute inset-0 z-20 hidden sm:block">
                <div className="absolute left-0 top-6 obsidian-glass rounded-2xl px-3.5 py-2.5 max-w-[175px]">
                  <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-magida-orange-glow">
                    <span className="h-1.5 w-1.5 rounded-full bg-magida-orange" />
                    {copy.hero.hudNodes[0].label}
                  </div>
                  <div className="mt-0.5 text-[11px] text-white/70">{copy.hero.hudNodes[0].sub}</div>
                </div>

                <div className="absolute right-0 top-12 obsidian-glass rounded-2xl px-3.5 py-2.5 max-w-[175px]">
                  <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-magida-red-ember">
                    <span className="h-1.5 w-1.5 rounded-full bg-magida-red-ember" />
                    {copy.hero.hudNodes[1].label}
                  </div>
                  <div className="mt-0.5 text-[11px] text-white/70">{copy.hero.hudNodes[1].sub}</div>
                </div>

                <div className="absolute left-2 bottom-12 obsidian-glass rounded-2xl px-3.5 py-2.5 max-w-[180px]">
                  <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-magida-orange-glow">
                    <span className="h-1.5 w-1.5 rounded-full bg-magida-orange" />
                    {copy.hero.hudNodes[2].label}
                  </div>
                  <div className="mt-0.5 text-[11px] text-white/70">{copy.hero.hudNodes[2].sub}</div>
                </div>

                <div className="absolute right-1 bottom-6 obsidian-glass rounded-2xl px-3.5 py-2.5 max-w-[185px]">
                  <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-white/85">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    {copy.hero.hudNodes[5].label}
                  </div>
                  <div className="mt-0.5 text-[11px] text-white/65">{copy.hero.hudNodes[5].sub}</div>
                </div>
              </div>
            </div>

            {/* Bottom Core Status Pill */}
            <div className="mt-1 inline-flex items-center gap-2.5 rounded-full bg-white/[0.04] border border-white/10 px-4 py-1.5 backdrop-blur-md">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-magida-orange opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-magida-orange" />
              </span>
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-white/80">
                {copy.hero.hudCore}
              </span>
              <span className="hidden sm:inline text-white/25">·</span>
              <span className="hidden sm:inline text-[11px] text-white/55">{copy.hero.hudStatus}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Verified Engineering Pillar Strip + Scroll Cue */}
      <div className="relative z-10 mx-auto w-full max-w-7xl px-5 sm:px-6 lg:px-8 pt-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 rounded-3xl border border-white/[0.08] bg-white/[0.025] p-4 sm:p-5 backdrop-blur-md">
          {copy.hero.telemetry.map((item, i) => (
            <div
              key={i}
              className={`px-2 py-1 ${
                i > 0 ? 'lg:border-l lg:border-white/[0.08] lg:pl-5' : ''
              }`}
            >
              <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-magida-orange-glow/85">
                {item.label}
              </div>
              <div className="mt-1 text-sm font-semibold text-white/95">{item.value}</div>
            </div>
          ))}
        </div>

        <div className="mt-6 flex justify-center">
          <a
            href="#story"
            className="inline-flex items-center gap-2 text-xs font-medium text-white/45 hover:text-magida-orange-glow transition-colors"
          >
            <span>{copy.hero.scrollHint}</span>
            <ArrowDown size={13} className="animate-bounce" />
          </a>
        </div>
      </div>
    </section>
  );
}
