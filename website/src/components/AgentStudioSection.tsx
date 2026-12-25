import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  FileText,
  Mic,
  Play,
  ShieldCheck,
  Sparkles,
  Terminal,
  Volume2,
  Zap,
} from 'lucide-react';
import { useSiteCopy } from '../lib/i18n';
import monolithImg from '../assets/generated/agent-core-monolith.webp';

/**
 * DEDICATED FLAGSHIP AI AGENT EXECUTION THEATER
 *
 * Positions MAGIDA's existing agent as an autonomous business execution engine:
 *   1. Natural language or voice instruction
 *   2. Sub-millisecond zero-token Skill Router (14 domain packs)
 *   3. Parallel store-isolated SQL tools
 *   4. Grounded financial KPI synthesis
 *   5. Cryptographic JWT confirmation gate (interactive approval!)
 *   6. Audit log verification + generated PDF/CSV/WhatsApp deliverable
 *   7. Spoken executive summary waveform
 */
export function AgentStudioSection() {
  const { copy } = useSiteCopy();
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [phase, setPhase] = useState<number>(5);
  const [approved, setApproved] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const timersRef = useRef<number[]>([]);

  const playbook = copy.agent.playbooks[selectedIdx] || copy.agent.playbooks[0];

  const clearTimers = () => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
  };

  useEffect(() => () => clearTimers(), []);

  const triggerPlaybook = (idx: number, withVoice = false) => {
    clearTimers();
    setSelectedIdx(idx);
    setApproved(false);
    setVoiceActive(withVoice);
    setPhase(1);

    const schedule = [
      { ms: withVoice ? 650 : 280, next: 2 },
      { ms: withVoice ? 1200 : 620, next: 3 },
      { ms: withVoice ? 1750 : 1020, next: 4 },
      { ms: withVoice ? 2250 : 1420, next: 5 },
    ];
    schedule.forEach(({ ms, next }) => {
      const id = window.setTimeout(() => {
        setPhase(next);
        if (next === 2) setVoiceActive(false);
      }, ms);
      timersRef.current.push(id);
    });
  };

  const handleVoiceDemo = () => {
    const nextIdx = (selectedIdx + 1) % copy.agent.playbooks.length;
    triggerPlaybook(nextIdx, true);
  };

  return (
    <section
      id="agent"
      className="relative overflow-hidden bg-obsidian-900 text-white py-24 sm:py-32"
    >
      {/* Top gradient shift from Warm Alabaster into Deep Obsidian */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-alabaster-100 via-[#2a1d17] to-obsidian-900"
      />

      {/* Ambient Monolith & Sun Orange Lighting */}
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        <img
          src={monolithImg}
          alt=""
          className="h-full w-full object-cover object-center opacity-[0.22]"
          loading="lazy"
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse 64% 52% at 50% 24%, rgba(255, 122, 26, 0.16) 0%, rgba(217, 30, 42, 0.10) 40%, rgba(9, 8, 7, 0.96) 78%)',
          }}
        />
        <div className="absolute inset-0 arch-grid-dark opacity-40" />
      </div>

      <div className="relative z-10 mx-auto max-w-7xl px-5 sm:px-6 lg:px-8 pt-10 space-y-16">
        {/* Header */}
        <div className="max-w-3xl space-y-5">
          <span className="eyebrow-dark">
            <Cpu size={12} />
            {copy.agent.eyebrow}
          </span>
          <h2 className="font-display font-extrabold text-[clamp(2.15rem,4.6vw,4rem)] leading-[1.03] tracking-[-0.035em] text-white">
            {copy.agent.title}
          </h2>
          <p className="text-base sm:text-lg text-white/65 leading-relaxed max-w-2xl">
            {copy.agent.subtitle}
          </p>
        </div>

        {/* Interactive Playable Execution Theater */}
        <div className="obsidian-glass rounded-[2.25rem] p-5 sm:p-8 lg:p-10 space-y-7">
          {/* Playbook Selector + Voice Command Trigger */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-6 border-b border-white/10">
            <div className="space-y-2.5">
              <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-white/45">
                {copy.agent.playbooksLabel}
              </div>
              <div className="flex flex-wrap gap-2">
                {copy.agent.playbooks.map((pb, idx) => (
                  <button
                    key={pb.id}
                    type="button"
                    onClick={() => triggerPlaybook(idx, false)}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold transition-all ${
                      selectedIdx === idx
                        ? 'bg-gradient-to-r from-magida-red via-[#F0441E] to-magida-orange text-white shadow-[0_8px_24px_-6px_rgba(217,30,42,0.7)]'
                        : 'bg-white/[0.05] text-white/70 border border-white/10 hover:text-white hover:border-magida-orange/40'
                    }`}
                  >
                    <Play size={11} className={selectedIdx === idx ? 'fill-white' : ''} />
                    <span>{pb.shortLabel}</span>
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={handleVoiceDemo}
              className={`inline-flex items-center justify-center gap-2.5 rounded-full px-5 py-3 text-xs font-semibold border transition-all shrink-0 ${
                voiceActive
                  ? 'bg-magida-red/25 border-magida-orange text-white shadow-ember-glow'
                  : 'bg-white/[0.06] border-white/15 text-white hover:border-magida-orange/60'
              }`}
            >
              <Mic size={15} className={voiceActive ? 'text-magida-orange animate-pulse' : 'text-magida-orange-glow'} />
              <span>{voiceActive ? copy.agent.voiceListening : copy.agent.voiceBtn}</span>
            </button>
          </div>

          {/* Live 2-Column Execution Pipeline */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8">
            {/* Left: Instruction -> Router -> Parallel SQL Tools */}
            <div className="lg:col-span-5 space-y-4">
              <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.16em] text-magida-orange-glow">
                <span>{copy.agent.pipelineTitle}</span>
                <span>store_id = $1</span>
              </div>

              {/* Step 1: Natural Instruction */}
              <div className="rounded-2xl bg-white/[0.045] border border-white/10 p-4 space-y-2">
                <div className="flex items-center justify-between text-[10px] font-mono text-white/45">
                  <span>01 · USER INSTRUCTION</span>
                  <span className="text-magida-orange-glow">FR / EN · VOICE</span>
                </div>
                <p className="text-sm font-medium text-white leading-relaxed">
                  “{playbook.prompt}”
                </p>
              </div>

              {/* Step 2: Zero-Token Skill Router */}
              <div
                className={`rounded-2xl border p-4 transition-all duration-500 ${
                  phase >= 2
                    ? 'bg-white/[0.04] border-magida-orange/35 opacity-100'
                    : 'bg-white/[0.02] border-white/5 opacity-35'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-magida-orange-glow">
                    <Zap size={12} />
                    02 · {copy.agent.routerBadge}
                  </span>
                  <span className="rounded-full bg-magida-orange/15 px-2 py-0.5 font-mono text-[10px] text-magida-orange-glow">
                    {playbook.pack}
                  </span>
                </div>
              </div>

              {/* Step 3: Parallel SQL Tool Calls */}
              <div
                className={`rounded-2xl border p-4 space-y-2.5 transition-all duration-500 ${
                  phase >= 3
                    ? 'bg-white/[0.04] border-white/15 opacity-100'
                    : 'bg-white/[0.02] border-white/5 opacity-35'
                }`}
              >
                <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-white/55">
                  <span className="inline-flex items-center gap-1.5">
                    <Terminal size={12} className="text-magida-red-ember" />
                    03 · {copy.agent.toolsBadge}
                  </span>
                  <span className="text-emerald-400">PARALLEL</span>
                </div>
                <div className="space-y-1.5">
                  {playbook.tools.map((tool) => (
                    <div
                      key={tool}
                      className="flex items-center justify-between rounded-xl bg-obsidian-950/85 border border-white/[0.08] px-3 py-2 font-mono text-[11px]"
                    >
                      <span className="text-white/90">{tool}()</span>
                      <span className="inline-flex items-center gap-1 text-[10px] text-emerald-400">
                        <CheckCircle2 size={11} /> OK
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Right: Grounded Diagnosis -> Cryptographic Confirmation Gate -> Spoken Summary */}
            <div className="lg:col-span-7 space-y-4">
              {/* Step 4: Grounded Synthesis & KPIs */}
              <div
                className={`rounded-2xl border p-5 space-y-4 transition-all duration-500 ${
                  phase >= 4
                    ? 'bg-white/[0.04] border-white/15 opacity-100 translate-y-0'
                    : 'bg-white/[0.02] border-white/5 opacity-30 translate-y-2'
                }`}
              >
                <div className="grid grid-cols-3 gap-2.5">
                  {playbook.kpis.map((kpi) => (
                    <div key={kpi.label} className="rounded-xl bg-obsidian-950/90 border border-white/10 p-3">
                      <div className="font-mono text-[9px] uppercase tracking-wider text-white/45 truncate">
                        {kpi.label}
                      </div>
                      <div className="mt-1 font-display font-extrabold text-sm sm:text-base text-white tabular">
                        {kpi.value}
                      </div>
                    </div>
                  ))}
                </div>

                <p className="text-xs sm:text-sm leading-relaxed text-white/80">
                  {playbook.finding}
                </p>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
                  <span className="inline-flex items-center gap-2 text-xs text-white/70">
                    <FileText size={14} className="text-magida-orange-glow" />
                    <span className="font-mono text-[11px]">{copy.agent.deliverableLabel}:</span>
                    <strong className="text-white font-semibold">{playbook.deliverable}</strong>
                  </span>
                </div>
              </div>

              {/* Step 5: Interactive Cryptographic Confirmation Gate */}
              <div
                className={`rounded-2xl border p-5 transition-all duration-500 ${
                  approved
                    ? 'bg-emerald-950/35 border-emerald-400/40'
                    : phase >= 5
                      ? 'bg-gradient-to-r from-magida-red/20 via-obsidian-900 to-magida-orange/15 border-magida-orange/45'
                      : 'bg-white/[0.02] border-white/5 opacity-30'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-magida-orange-glow">
                      <ShieldCheck size={13} />
                      <span>{copy.agent.confirmTitle}</span>
                    </div>
                    <p className="text-xs sm:text-sm font-medium text-white/90">
                      {playbook.confirmationSummary}
                    </p>
                  </div>

                  {approved ? (
                    <span className="inline-flex items-center gap-2 rounded-full bg-emerald-500/20 border border-emerald-400/40 px-4 py-2 font-mono text-[11px] font-semibold text-emerald-300 shrink-0">
                      <CheckCircle2 size={14} />
                      {copy.agent.approvedBadge}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setApproved(true)}
                      className="magida-cta-primary py-2.5 px-5 text-xs shrink-0"
                    >
                      <Sparkles size={13} />
                      <span>{copy.agent.confirmBtn}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Step 6: Spoken Executive Summary Waveform */}
              <div
                className={`rounded-2xl bg-obsidian-950/80 border border-white/10 p-4 flex items-start gap-3.5 transition-opacity duration-500 ${
                  phase >= 5 ? 'opacity-100' : 'opacity-30'
                }`}
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-magida-orange/15 border border-magida-orange/35 text-magida-orange-glow">
                  <Volume2 size={16} />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-white/50">
                      {copy.agent.spokenLabel}
                    </span>
                    <span className="inline-flex items-end gap-[3px] h-3.5" aria-hidden="true">
                      {[0, 120, 240, 360, 180, 90].map((delay, i) => (
                        <span
                          key={i}
                          className="w-[2.5px] h-full rounded-full bg-gradient-to-t from-magida-red to-magida-orange animate-magida-wave"
                          style={{ animationDelay: `${delay}ms` }}
                        />
                      ))}
                    </span>
                  </div>
                  <p className="text-xs sm:text-[13px] italic text-white/80 leading-relaxed">
                    “{playbook.spokenReply}”
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 14 Domain Skill Packs Architectural Directory */}
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div>
              <h3 className="font-display font-bold text-2xl sm:text-3xl text-white">
                {copy.agent.skillPacksTitle}
              </h3>
              <p className="mt-1 text-sm text-white/55">{copy.agent.skillPacksSubtitle}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-2.5">
            {copy.agent.skillPacks.map((pack, idx) => (
              <div
                key={pack.name}
                className="rounded-2xl bg-white/[0.03] border border-white/[0.08] p-3.5 hover:border-magida-orange/40 hover:bg-white/[0.055] transition-all"
              >
                <div className="font-mono text-[10px] text-magida-orange-glow/85">
                  {String(idx + 1).padStart(2, '0')}
                </div>
                <div className="mt-1 text-xs font-bold text-white leading-snug">{pack.name}</div>
                <p className="mt-1 text-[11px] leading-relaxed text-white/50">{pack.desc}</p>
              </div>
            ))}
          </div>

          {/* Multi-Provider Fallback Resilience Strip */}
          <div className="rounded-3xl bg-gradient-to-r from-magida-red/15 via-white/[0.03] to-magida-orange/15 border border-white/10 p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1 max-w-2xl">
              <div className="text-sm font-bold text-white">{copy.agent.fallbackTitle}</div>
              <p className="text-xs sm:text-sm text-white/60 leading-relaxed">{copy.agent.fallbackDesc}</p>
            </div>
            <div className="flex flex-wrap gap-1.5 shrink-0">
              {['Gemini', 'Groq', 'OpenRouter', 'Cerebras', 'Mistral', 'GitHub', 'Local SQL'].map((p) => (
                <span
                  key={p}
                  className="rounded-full bg-obsidian-950/90 border border-white/15 px-3 py-1 font-mono text-[10px] text-white/80"
                >
                  {p}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Transition back to Warm Alabaster */}
      <div
        aria-hidden="true"
        className="pointer-events-none mt-24 h-24 w-full bg-gradient-to-b from-obsidian-900 via-[#2a1d17] to-alabaster-100"
      />
    </section>
  );
}
