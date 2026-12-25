import { useEffect, useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, Copy, Download, Sparkles, X } from 'lucide-react';
import { MagidaLogo } from './MagidaMark';
import { useSiteCopy } from '../lib/i18n';
import { MAGIDA_LINKS } from '../lib/links';
import monolithImg from '../assets/generated/agent-core-monolith.webp';

interface FinalCtaAndFooterProps {
  demoOpen: boolean;
  onOpenDemo: () => void;
  onCloseDemo: () => void;
}

export function FinalCtaAndFooter({
  demoOpen,
  onOpenDemo,
  onCloseDemo,
}: FinalCtaAndFooterProps) {
  const { lang, setLang, copy } = useSiteCopy();

  // Interactive Enterprise Demo Brief State
  const [name, setName] = useState('');
  const [business, setBusiness] = useState('');
  const [segment, setSegment] = useState(0);
  const [deploy, setDeploy] = useState(0);
  const [notes, setNotes] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!demoOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseDemo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [demoOpen, onCloseDemo]);

  const handleCopyBrief = async () => {
    const segLabel = copy.demoModal.segments[segment] || copy.demoModal.segments[0];
    const depLabel = copy.demoModal.deploys[deploy] || copy.demoModal.deploys[0];
    const brief = [
      'MAGIDA Enterprise Deployment Inquiry',
      `Name: ${name.trim() || '—'}`,
      `Business: ${business.trim() || '—'}`,
      `Segment: ${segLabel}`,
      `Deployment: ${depLabel}`,
      notes.trim() ? `Notes: ${notes.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await navigator.clipboard.writeText(brief);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2600);
    } catch {}
  };

  return (
    <>
      {/* =====================================================================
          CINEMATIC FINALE CTA
         ===================================================================== */}
      <section className="relative overflow-hidden bg-obsidian-950 text-white py-28 sm:py-36">
        <div className="pointer-events-none absolute inset-0" aria-hidden="true">
          <img
            src={monolithImg}
            alt=""
            className="h-full w-full object-cover object-center opacity-35"
            loading="lazy"
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                'radial-gradient(ellipse 68% 60% at 50% 50%, rgba(255, 122, 26, 0.20) 0%, rgba(217, 30, 42, 0.16) 38%, rgba(7, 6, 6, 0.94) 76%)',
            }}
          />
        </div>

        <div className="relative z-10 mx-auto max-w-4xl px-5 sm:px-6 lg:px-8 text-center space-y-7">
          <span className="eyebrow-dark">{copy.finale.eyebrow}</span>
          <h2 className="font-display font-extrabold text-[clamp(2.4rem,5.5vw,4.9rem)] leading-[0.98] tracking-[-0.038em] text-white">
            <span className="block">{copy.finale.titleLine1}</span>
            <span className="block magida-gradient-text pb-1">{copy.finale.titleLine2}</span>
          </h2>
          <p className="mx-auto max-w-2xl text-base sm:text-lg text-white/65 leading-relaxed">
            {copy.finale.subtitle}
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3.5 pt-2">
            <a
              href={MAGIDA_LINKS.welcome}
              target="_blank"
              rel="noopener noreferrer"
              className="magida-cta-primary"
            >
              <Sparkles size={16} />
              <span>{copy.finale.ctaPrimary}</span>
              <ArrowRight size={16} />
            </a>

            <button
              type="button"
              onClick={onOpenDemo}
              className="magida-cta-secondary-dark"
            >
              <span>{copy.finale.ctaDemo}</span>
            </button>

            <a
              href={MAGIDA_LINKS.download}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium text-white/70 hover:text-magida-orange-glow transition-colors"
            >
              <Download size={15} />
              <span>{copy.finale.ctaApk}</span>
            </a>
          </div>
        </div>
      </section>

      {/* =====================================================================
          ENTERPRISE ARCHITECTURAL FOOTER
         ===================================================================== */}
      <footer className="bg-obsidian-950 border-t border-white/[0.08] text-white pt-16 pb-12">
        <div className="mx-auto max-w-7xl px-5 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-10 pb-14 border-b border-white/[0.08]">
            <div className="md:col-span-5 space-y-4">
              <MagidaLogo dark size={34} />
              <p className="text-sm text-white/55 leading-relaxed max-w-sm">
                {copy.footer.tagline}
              </p>
              <div className="inline-flex items-center rounded-full bg-white/[0.05] border border-white/10 p-0.5 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => setLang('en')}
                  className={`rounded-full px-3 py-1 transition-all ${
                    lang === 'en' ? 'bg-magida-red text-white' : 'text-white/55 hover:text-white'
                  }`}
                >
                  English
                </button>
                <button
                  type="button"
                  onClick={() => setLang('fr')}
                  className={`rounded-full px-3 py-1 transition-all ${
                    lang === 'fr' ? 'bg-magida-red text-white' : 'text-white/55 hover:text-white'
                  }`}
                >
                  Français
                </button>
              </div>
            </div>

            <div className="md:col-span-2 space-y-3">
              <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-magida-orange-glow">
                {copy.footer.colPlatform}
              </div>
              <ul className="space-y-2.5 text-sm text-white/60">
                <li>
                  <a href="#story" className="hover:text-white transition-colors">
                    {copy.nav.story}
                  </a>
                </li>
                <li>
                  <a href="#platform" className="hover:text-white transition-colors">
                    {copy.nav.product}
                  </a>
                </li>
                <li>
                  <a href="#agent" className="hover:text-white transition-colors">
                    {copy.footer.links.cloudDeploy}
                  </a>
                </li>
                <li>
                  <a href="#offline" className="hover:text-white transition-colors">
                    {copy.footer.links.localHub}
                  </a>
                </li>
              </ul>
            </div>

            <div className="md:col-span-3 space-y-3">
              <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-magida-orange-glow">
                {copy.footer.colDeploy}
              </div>
              <ul className="space-y-2.5 text-sm text-white/60">
                <li>
                  <a
                    href={MAGIDA_LINKS.welcome}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-white transition-colors"
                  >
                    {copy.footer.links.webApp}
                  </a>
                </li>
                <li>
                  <a
                    href={MAGIDA_LINKS.setup}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-white transition-colors"
                  >
                    {copy.footer.links.setupWizard}
                  </a>
                </li>
                <li>
                  <a
                    href={MAGIDA_LINKS.download}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-white transition-colors"
                  >
                    {copy.footer.links.downloadApk}
                  </a>
                </li>
                <li>
                  <a
                    href={MAGIDA_LINKS.login}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-white transition-colors"
                  >
                    {copy.footer.links.signIn}
                  </a>
                </li>
              </ul>
            </div>

            <div className="md:col-span-2 space-y-3">
              <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-magida-orange-glow">
                {copy.footer.colCompany}
              </div>
              <ul className="space-y-2.5 text-sm text-white/60">
                <li>
                  <button
                    type="button"
                    onClick={onOpenDemo}
                    className="hover:text-white transition-colors text-left"
                  >
                    {copy.footer.links.enterpriseDemo}
                  </button>
                </li>
                <li>
                  <a
                    href={MAGIDA_LINKS.companySite}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 hover:text-white transition-colors"
                  >
                    <span>{copy.footer.links.companyPortal}</span>
                    <ArrowUpRight size={13} />
                  </a>
                </li>
                <li>
                  <a
                    href={MAGIDA_LINKS.githubRepo}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 hover:text-white transition-colors"
                  >
                    <span>{copy.footer.links.sourceDocs}</span>
                    <ArrowUpRight size={13} />
                  </a>
                </li>
              </ul>
            </div>
          </div>

          {/* Bottom Legal & GianTech Empire Attribution */}
          <div className="pt-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-white/45">
            <div>
              © {new Date().getFullYear()} {copy.footer.rights}
            </div>
            <a
              href={MAGIDA_LINKS.companySite}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-full bg-white/[0.04] border border-white/10 px-4 py-1.5 text-white/70 hover:text-white hover:border-magida-orange/45 transition-all"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-magida-orange" />
              <span>{copy.footer.builtBy}</span>
              <span className="text-white/30">·</span>
              <span className="font-mono text-[11px] text-magida-orange-glow">tchuekam.com</span>
            </a>
          </div>
        </div>
      </footer>

      {/* =====================================================================
          INTERACTIVE ENTERPRISE DEMO & DEPLOYMENT MODAL
         ===================================================================== */}
      {demoOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="magida-demo-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md"
          onClick={onCloseDemo}
        >
          <div
            className="relative w-full max-w-xl rounded-[2rem] bg-obsidian-900 border border-white/15 p-6 sm:p-8 text-white shadow-2xl max-h-[90vh] overflow-y-auto space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 id="magida-demo-title" className="font-display font-bold text-2xl text-white">
                  {copy.demoModal.title}
                </h3>
                <p className="mt-1 text-xs sm:text-sm text-white/60 leading-relaxed">
                  {copy.demoModal.subtitle}
                </p>
              </div>
              <button
                type="button"
                onClick={onCloseDemo}
                aria-label={copy.demoModal.close}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-white/70 hover:text-white hover:bg-white/[0.15] transition-colors"
              >
                <X size={16} />
              </button>
            </div>

            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-white/75">{copy.demoModal.nameLabel}</span>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={copy.demoModal.namePlaceholder}
                    className="w-full rounded-xl bg-white/[0.05] border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder:text-white/30 outline-none focus:border-magida-orange"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-white/75">{copy.demoModal.businessLabel}</span>
                  <input
                    type="text"
                    value={business}
                    onChange={(e) => setBusiness(e.target.value)}
                    placeholder={copy.demoModal.businessPlaceholder}
                    className="w-full rounded-xl bg-white/[0.05] border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder:text-white/30 outline-none focus:border-magida-orange"
                  />
                </label>
              </div>

              <div className="space-y-1.5">
                <span className="text-xs font-medium text-white/75">{copy.demoModal.segmentLabel}</span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {copy.demoModal.segments.map((s, idx) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setSegment(idx)}
                      className={`rounded-xl px-3 py-2 text-left text-xs font-medium border transition-all ${
                        segment === idx
                          ? 'bg-magida-red/20 border-magida-orange text-white'
                          : 'bg-white/[0.03] border-white/10 text-white/65 hover:text-white'
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-xs font-medium text-white/75">{copy.demoModal.deployLabel}</span>
                <div className="flex flex-wrap gap-2">
                  {copy.demoModal.deploys.map((d, idx) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDeploy(idx)}
                      className={`rounded-full px-3.5 py-1.5 text-xs font-medium border transition-all ${
                        deploy === idx
                          ? 'bg-gradient-to-r from-magida-red to-magida-orange border-transparent text-white'
                          : 'bg-white/[0.04] border-white/10 text-white/65 hover:text-white'
                      }`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-white/75">{copy.demoModal.notesLabel}</span>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={copy.demoModal.notesPlaceholder}
                  className="w-full rounded-xl bg-white/[0.05] border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder:text-white/30 outline-none focus:border-magida-orange resize-none"
                />
              </label>
            </div>

            <div className="flex flex-col sm:flex-row items-center gap-2.5 pt-2">
              <button
                type="button"
                onClick={handleCopyBrief}
                className="magida-cta-secondary-dark w-full sm:w-auto whitespace-nowrap text-xs py-3 px-5"
              >
                {copied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                <span>{copied ? copy.demoModal.copiedBrief : copy.demoModal.copyBrief}</span>
              </button>

              <a
                href={MAGIDA_LINKS.companySite}
                target="_blank"
                rel="noopener noreferrer"
                className="magida-cta-primary w-full sm:flex-1 whitespace-nowrap text-xs py-3 px-5"
              >
                <span>{copy.demoModal.visitPortal}</span>
                <ArrowUpRight size={15} />
              </a>
            </div>

            <div className="text-center pt-1">
              <a
                href={MAGIDA_LINKS.welcome}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-white/55 hover:text-magida-orange-glow underline underline-offset-4 transition-colors"
              >
                {copy.demoModal.launchDirect}
              </a>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
