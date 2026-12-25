import { useState } from 'react';
import { Cloud, Database, QrCode, Server, Smartphone, Wallet, WifiOff } from 'lucide-react';
import { useSiteCopy } from '../lib/i18n';
import architectureImg from '../assets/generated/flagship-retail-architecture.webp';

export function OfflineArchitectureSection() {
  const { copy } = useSiteCopy();
  const [modeId, setModeId] = useState<'offline' | 'lan' | 'cloud'>('offline');

  const activeMode = copy.offline.modes.find((m) => m.id === modeId) || copy.offline.modes[0];

  return (
    <section id="offline" className="relative bg-alabaster-100 text-ink-950 py-20 sm:py-28">
      <div className="mx-auto max-w-7xl px-5 sm:px-6 lg:px-8 space-y-14">
        {/* Header */}
        <div className="max-w-3xl space-y-5">
          <span className="eyebrow-light">{copy.offline.eyebrow}</span>
          <h2 className="font-display font-extrabold text-[clamp(2.1rem,4.5vw,3.8rem)] leading-[1.03] tracking-[-0.035em] text-ink-950">
            {copy.offline.title}
          </h2>
          <p className="text-base sm:text-lg text-ink-600 leading-relaxed max-w-2xl">
            {copy.offline.subtitle}
          </p>
        </div>

        {/* Interactive 3-Mode Infrastructure Explorer + Bespoke Flagship Architecture Photo */}
        <div className="editorial-card rounded-[2.25rem] overflow-hidden grid grid-cols-1 lg:grid-cols-12">
          {/* Left Architectural Photography */}
          <div className="lg:col-span-6 relative min-h-[280px] lg:min-h-[460px] bg-obsidian-950">
            <img
              src={architectureImg}
              alt="Contemporary African flagship supermarket and wholesale showroom"
              className="h-full w-full object-cover"
              loading="lazy"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-obsidian-950/90 via-obsidian-950/25 to-transparent" />

            <div className="absolute bottom-5 left-5 right-5 flex flex-wrap items-center justify-between gap-3">
              <span className="inline-flex items-center gap-2 rounded-full bg-obsidian-950/85 border border-magida-orange/45 px-3.5 py-1.5 font-mono text-[10px] uppercase tracking-widest text-magida-orange-glow backdrop-blur-md">
                {modeId === 'offline' ? (
                  <WifiOff size={12} />
                ) : modeId === 'lan' ? (
                  <Server size={12} />
                ) : (
                  <Cloud size={12} />
                )}
                <span>{activeMode.badge}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1 font-mono text-[10px] font-semibold text-ink-950 shadow-sm">
                <Smartphone size={12} className="text-magida-red" />
                Android APK · PWA · Windows Hub
              </span>
            </div>
          </div>

          {/* Right Mode Switcher & Technical Specs */}
          <div className="lg:col-span-6 p-6 sm:p-9 flex flex-col justify-between gap-6 bg-white">
            <div className="space-y-6">
              <div className="flex flex-wrap gap-2">
                {copy.offline.modes.map((m) => {
                  const active = m.id === modeId;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setModeId(m.id)}
                      className={`rounded-full px-4 py-2 text-xs font-semibold transition-all ${
                        active
                          ? 'bg-gradient-to-r from-magida-red to-magida-orange text-white shadow-sm'
                          : 'bg-alabaster-100 text-ink-600 border border-ink-950/10 hover:border-magida-red/35'
                      }`}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>

              <div className="space-y-3">
                <h3 className="font-display font-bold text-2xl sm:text-3xl leading-tight text-ink-950">
                  {activeMode.headline}
                </h3>
                <p className="text-sm sm:text-[15px] leading-relaxed text-ink-600">
                  {activeMode.desc}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-4 border-t border-ink-950/[0.08]">
              {activeMode.specs.map((spec) => (
                <div
                  key={spec.label}
                  className="rounded-2xl bg-alabaster-100 border border-ink-950/[0.06] p-3.5"
                >
                  <div className="font-mono text-[9px] uppercase tracking-wider text-ink-400">
                    {spec.label}
                  </div>
                  <div className="mt-1 text-xs font-bold text-ink-950">{spec.value}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Three Supporting Pillars: Payments, QR Pairing, Backup */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {copy.offline.pillars.map((pillar, i) => {
            const Icon = i === 0 ? Wallet : i === 1 ? QrCode : Database;
            return (
              <div key={pillar.tag} className="editorial-card rounded-3xl p-6 sm:p-7 space-y-3.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-magida-red/15 to-magida-orange/15 text-magida-red">
                    <Icon size={19} />
                  </span>
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-400">
                    {pillar.tag}
                  </span>
                </div>
                <h3 className="font-display font-bold text-lg text-ink-950">{pillar.title}</h3>
                <p className="text-sm leading-relaxed text-ink-600">{pillar.body}</p>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
