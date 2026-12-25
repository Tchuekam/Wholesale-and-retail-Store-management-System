import { useEffect, useState } from 'react';
import { ArrowUpRight, Menu, X } from 'lucide-react';
import { MagidaLogo } from './MagidaMark';
import { useSiteCopy } from '../lib/i18n';
import { MAGIDA_LINKS } from '../lib/links';

interface NavbarProps {
  onOpenDemo: () => void;
}

export function Navbar({ onOpenDemo }: NavbarProps) {
  const { lang, setLang, copy } = useSiteCopy();
  const [scrolled, setScrolled] = useState(false);
  const [progress, setProgress] = useState(0);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      const y = window.scrollY;
      setScrolled(y > 28);
      const max = document.documentElement.scrollHeight - window.innerHeight;
      setProgress(max > 0 ? Math.min(1, Math.max(0, y / max)) : 0);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const navItems = [
    { href: '#story', label: copy.nav.story },
    { href: '#platform', label: copy.nav.product },
    { href: '#agent', label: copy.nav.agent },
    { href: '#offline', label: copy.nav.offline },
    { href: '#faq', label: copy.nav.faq },
  ];

  return (
    <header className="fixed inset-x-0 top-0 z-50 transition-all duration-300">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 pt-3">
        <nav
          aria-label="Primary navigation"
          className={`relative flex items-center justify-between rounded-full px-4 sm:px-5 py-2.5 transition-all duration-300 ${
            scrolled
              ? 'bg-obsidian-900/90 border border-white/15 shadow-[0_18px_50px_-18px_rgba(0,0,0,0.88)] backdrop-blur-xl'
              : 'bg-obsidian-900/50 border border-white/10 backdrop-blur-md'
          }`}
        >
          {/* Scroll progress ember hairline inside navbar */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 left-6 right-6 h-[1.5px] overflow-hidden rounded-full bg-white/[0.05]"
          >
            <div
              className="h-full origin-left bg-gradient-to-r from-magida-red via-magida-orange to-magida-orange-glow transition-transform duration-75"
              style={{ transform: `scaleX(${progress})` }}
            />
          </div>

          <a
            href="#top"
            className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-magida-orange rounded-xl"
            aria-label="MAGIDA Home"
          >
            <MagidaLogo dark size={32} />
          </a>

          <div className="hidden lg:flex items-center gap-1">
            {navItems.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="rounded-full px-3.5 py-2 text-[13px] font-medium text-white/70 hover:text-white hover:bg-white/[0.06] transition-colors"
              >
                {item.label}
              </a>
            ))}
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5">
            {/* Bilingual EN / FR switch */}
            <div
              role="group"
              aria-label="Language switch"
              className="inline-flex items-center rounded-full bg-white/[0.06] border border-white/10 p-0.5 text-[11px] font-semibold"
            >
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`rounded-full px-2.5 py-1 transition-all ${
                  lang === 'en'
                    ? 'bg-gradient-to-r from-magida-red to-magida-orange text-white shadow-sm'
                    : 'text-white/60 hover:text-white'
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => setLang('fr')}
                className={`rounded-full px-2.5 py-1 transition-all ${
                  lang === 'fr'
                    ? 'bg-gradient-to-r from-magida-red to-magida-orange text-white shadow-sm'
                    : 'text-white/60 hover:text-white'
                }`}
              >
                FR
              </button>
            </div>

            <a
              href={MAGIDA_LINKS.login}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden sm:inline-flex items-center rounded-full px-3.5 py-2 text-[13px] font-medium text-white/75 hover:text-white transition-colors"
            >
              {copy.nav.signIn}
            </a>

            <a
              href={MAGIDA_LINKS.welcome}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-magida-red via-[#F0441E] to-magida-orange px-4 py-2 text-[13px] font-semibold text-white shadow-[0_10px_28px_-8px_rgba(217,30,42,0.65)] hover:brightness-110 transition-all active:scale-[0.98]"
            >
              <span>{copy.nav.launch}</span>
              <ArrowUpRight size={14} />
            </a>

            <button
              type="button"
              onClick={() => setMobileOpen((v) => !v)}
              aria-label={mobileOpen ? copy.nav.menuClose : copy.nav.menuOpen}
              aria-expanded={mobileOpen}
              className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/[0.08] border border-white/10 text-white hover:bg-white/[0.14] transition-colors"
            >
              {mobileOpen ? <X size={17} /> : <Menu size={17} />}
            </button>
          </div>
        </nav>
      </div>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="lg:hidden mx-4 mt-2 rounded-3xl obsidian-glass p-5 space-y-4">
          <div className="flex flex-col space-y-1">
            {navItems.map((item) => (
              <a
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className="rounded-2xl px-4 py-3 text-sm font-medium text-white/85 hover:bg-white/[0.06] hover:text-white transition-colors"
              >
                {item.label}
              </a>
            ))}
          </div>
          <div className="pt-3 border-t border-white/10 flex flex-col gap-2.5">
            <a
              href={MAGIDA_LINKS.welcome}
              target="_blank"
              rel="noopener noreferrer"
              className="magida-cta-primary w-full text-center text-sm"
            >
              <span>{copy.nav.launch}</span>
              <ArrowUpRight size={15} />
            </a>
            <div className="grid grid-cols-2 gap-2">
              <a
                href={MAGIDA_LINKS.login}
                target="_blank"
                rel="noopener noreferrer"
                className="magida-cta-secondary-dark text-xs py-2.5 px-3"
              >
                {copy.nav.signIn}
              </a>
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  onOpenDemo();
                }}
                className="magida-cta-secondary-dark text-xs py-2.5 px-3"
              >
                Demo
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
