import { useEffect, useState } from 'react';
import Lenis from 'lenis';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { I18nProvider } from './lib/i18n';
import { Navbar } from './components/Navbar';
import { HeroSection } from './components/HeroSection';
import { StorySection } from './components/StorySection';
import { ProductShowcase } from './components/ProductShowcase';
import { AgentStudioSection } from './components/AgentStudioSection';
import { OfflineArchitectureSection } from './components/OfflineArchitectureSection';
import { SegmentsAndTrustSection } from './components/SegmentsAndTrustSection';
import { FinalCtaAndFooter } from './components/FinalCtaAndFooter';

gsap.registerPlugin(ScrollTrigger);

function LandingExperience() {
  const [demoOpen, setDemoOpen] = useState(false);

  // Silky Lenis inertia smooth scroll synced to GSAP ScrollTrigger (auto-disabled under reduced motion)
  useEffect(() => {
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    const lenis = new Lenis({
      duration: 1.08,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      smoothWheel: true,
      touchMultiplier: 1.4,
    });

    lenis.on('scroll', ScrollTrigger.update);

    const raf = (time: number) => {
      lenis.raf(time * 1000);
    };
    gsap.ticker.add(raf);
    gsap.ticker.lagSmoothing(0);

    // Smooth anchor navigation integrated with Lenis
    const onAnchorClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement | null)?.closest('a[href^="#"]') as HTMLAnchorElement | null;
      if (!target) return;
      const hash = target.getAttribute('href');
      if (!hash || hash === '#') return;
      const dest = document.querySelector(hash);
      if (!dest) return;
      e.preventDefault();
      lenis.scrollTo(dest as HTMLElement, { offset: -72 });
    };
    document.addEventListener('click', onAnchorClick);

    return () => {
      document.removeEventListener('click', onAnchorClick);
      gsap.ticker.remove(raf);
      lenis.destroy();
    };
  }, []);

  return (
    <div className="min-h-screen bg-obsidian-900 text-white">
      <Navbar onOpenDemo={() => setDemoOpen(true)} />
      <main>
        <HeroSection />
        <StorySection />
        <ProductShowcase />
        <AgentStudioSection />
        <OfflineArchitectureSection />
        <SegmentsAndTrustSection onOpenDemo={() => setDemoOpen(true)} />
      </main>
      <FinalCtaAndFooter
        demoOpen={demoOpen}
        onOpenDemo={() => setDemoOpen(true)}
        onCloseDemo={() => setDemoOpen(false)}
      />
    </div>
  );
}

export default function App() {
  return (
    <I18nProvider>
      <LandingExperience />
    </I18nProvider>
  );
}
