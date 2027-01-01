import { Link, Navigate } from 'react-router-dom';
import { returning } from './Legal';
import {
  ShieldCheck,
  CloudUpload,
  Coins,
  ArrowLeftRight,
  ArrowRight,
  Repeat,
  History,
  Search,
  Bot,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

// Copper's public front door. Brand-fixed colours (not theme tokens) so the page
// reads the same for everyone — like the logo, it's a brand surface. Returning
// users never see it: they're bounced to their dashboard below.

interface Feature {
  icon: LucideIcon;
  title: string;
  desc: React.ReactNode;
}

// Only things Copper genuinely does today — no aspirational claims.
const FEATURES: Feature[] = [
  {
    icon: Search,
    title: 'Find any entry',
    desc: 'Filter by account, category, tag or dates, or just search “coffee” — typos and all.',
  },
  {
    icon: ShieldCheck,
    title: 'No bank login',
    desc: 'Copper never connects to your bank. What you enter is kept on your device, and in your own Google Drive if you turn on sync. Download it all as one file whenever you like, with a password if you want.',
  },
  {
    icon: CloudUpload,
    title: 'The same on every device',
    desc: 'Connect your Google Drive and Copper keeps a copy there, so your phone and laptop show the same entries.',
  },
  {
    icon: Coins,
    title: 'Multi-currency',
    desc: 'Hold accounts in different currencies, each with its own clear total.',
  },
  {
    icon: Repeat,
    title: 'Repeating entries',
    desc: 'Rent and subscriptions add themselves on the day. For amounts that change, like a water bill or a cook’s pay, Copper asks first: add the real amount, or skip it.',
  },
  {
    icon: History,
    title: 'Undo and a full history',
    desc: 'Undo a change you just made, and see who changed what and when — handy when two of you keep the books.',
  },
  {
    icon: ArrowLeftRight,
    title: 'Bring your history',
    desc: 'Import a CSV file from a spreadsheet, your bank or another app, or paste in a few rows.',
  },
  {
    icon: Bot,
    title: 'Works with your AI assistant',
    desc: (
      <>
        Point your AI assistant at{' '}
        <a href="/llms.txt" className="break-words font-medium text-[#9E5429] underline underline-offset-2">
          copper.ashishnitinpatil.com<wbr />/llms.txt
        </a>
        , then give it a statement or receipts. Paste the list it gives back into Copper. It can’t see or change anything in Copper.
      </>
    ),
  },
];

const SHOTS: { src: string; alt: string; title: string; desc: string }[] = [
  {
    src: '/screens/budgets.webp',
    alt: 'The Budgets page: how much is left this month in all and for each category, with one gone over',
    title: 'Know what’s left this month',
    desc: 'Set a monthly limit for groceries, eating out or anything else. Copper shows what’s left and how many days are left to spend it in.',
  },
  {
    src: '/screens/reports.webp',
    alt: 'The Reports page: a month’s spent, earned and net, then spending by category, rent first, then groceries and eating out',
    title: 'See where it goes',
    desc: 'Spending and income by category, for any month, quarter or year, across all your accounts or just one — compared with the period before.',
  },
];

// What's owed, as the app handles it today. Not a sequence, so no numbers.
const OWED: { title: string; desc: string }[] = [
  {
    title: 'Card bills',
    desc: 'Tell Copper your card’s statement day and due day, and it works out each bill, when it’s due, and whether you’ve paid it. Bills you still need to pay wait in To do on your Dashboard. Copper doesn’t send reminders, so that’s the place to check.',
  },
  {
    title: 'Instalment plans',
    desc: 'Spread a big purchase, or a whole card bill, over months, with or without interest. Balance transfers too. All your plans are listed together, with what’s still owed and how far along each is.',
  },
  {
    title: 'Loans',
    desc: 'Each payment is split into what pays down the loan and what’s interest, the way your bank does it, so what you still owe matches your statement.',
  },
];

// The setup, in the order you'd actually do it — numbering earns its place here.
const SHARE_STEPS: { title: string; desc: string }[] = [
  {
    title: 'Sign in as yourself',
    desc: 'Each person uses their own Google account — no shared login to hand around.',
  },
  {
    title: 'Invite your partner',
    desc: 'One of you shares it with the other’s Google account and sends them a link.',
  },
  {
    title: 'Connect, and go',
    desc: 'The other opens the link and accepts. From then on, you both see each other’s entries.',
  },
];

// Answers to what people ask before trying Copper. Also given to search
// engines as an FAQ (see FAQ_DATA). Every answer true to what the code does.
const FAQ: { q: string; a: string; link?: { to: string; label: string } }[] = [
  {
    q: 'Is Copper free?',
    a: 'Yes. There are no ads and no paid tier.',
  },
  {
    q: 'Can I look around first?',
    a: 'Yes. Try with sample data opens Copper with a made-up household’s money in it: spending, budgets, card bills, a loan. Change anything you like. None of it is saved or mixed with yours.',
  },
  {
    q: 'Do I need an account?',
    a: 'No. Open Copper and start tracking. Sign in with Google only if you want it on a second device, or shared with your partner.',
  },
  {
    q: 'Where is my data kept?',
    a: 'On your device, in your browser’s storage. If you turn on sync, a copy is kept in your own Google Drive. Copper has no server that holds anyone’s data.',
    link: { to: '/privacy', label: 'How your data is handled' },
  },
  {
    q: 'Can my partner and I use it together?',
    a: 'Yes. You each sign in with your own Google account and share one set of finances through Drive, so entries from either phone show up for both.',
    link: { to: '/for-couples', label: 'Copper for couples' },
  },
  {
    q: 'Can it keep track of credit cards and loans?',
    a: 'Yes. Copper works out each card bill and its due date, keeps track of purchases and card bills you pay in instalments, and splits loan payments into what pays down the loan and what’s interest. All of them show up ahead of time in the Cashflow forecast.',
  },
  {
    q: 'Does it work on my phone, and offline?',
    a: 'Yes. Install it from your browser on a phone or computer and it opens like any other app. It works without a connection and syncs when you’re back online.',
  },
  {
    q: 'Can I bring in my spreadsheet or bank statement?',
    a: 'Yes, as a CSV file, or by pasting rows in. It only needs a date and an amount; there’s a template for the rest. Copper leaves out rows that are already in, so you only add what’s missing.',
    link: { to: '/import-csv', label: 'What the file needs' },
  },
  {
    q: 'Does an AI see my spending?',
    a: 'No. Copper never sends your data to an AI. If you turn on sync, a copy goes to your own Google Drive and nowhere else. If you like, point your own AI assistant at copper.ashishnitinpatil.com/llms.txt, give it a statement or receipts, and paste the list it gives back into Copper. The company behind your AI sees whatever you give it.',
  },
];

const FAQ_DATA = JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: FAQ.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
});

function CopperButton({
  to,
  variant,
  children,
}: {
  to: string;
  variant: 'solid' | 'ghost';
  children: React.ReactNode;
}) {
  const base =
    'inline-flex items-center justify-center gap-2 rounded-full px-6 py-3 text-sm font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D58A4F]';
  const styles =
    variant === 'solid'
      ? 'bg-[#B4682F] text-[#FDF6EE] shadow-lg shadow-[#B4682F]/30 hover:bg-[#9E5429] hover:-translate-y-0.5'
      : 'border border-[#E7C9A8]/40 text-[#F6EDE3] hover:border-[#E7C9A8]/70 hover:bg-white/5';
  return (
    // The sample needs a page of its own, loaded afresh (see demo/demo.ts).
    <Link to={to} reloadDocument={to === '/demo'} className={`${base} ${styles}`}>
      {children}
    </Link>
  );
}


/** Opens a screenshot on its own, where it can be zoomed (they're shot at 2×). */
function FullSize({ src, children }: { src: string; children: React.ReactNode }) {
  return (
    <a href={src} target="_blank" rel="noopener" title="See full size" className="cursor-zoom-in">
      {children}
    </a>
  );
}

export function Landing() {
  if (returning()) return <Navigate to="/dashboard" replace />;

  return (
    <main className="min-h-full bg-[#FBF7F2] text-[#33241A]">
      {/* ── Hero ── warm-ink, matching the installed app tile + social card ── */}
      <section className="relative overflow-hidden bg-[radial-gradient(120%_130%_at_20%_15%,#2c1d13_0%,#1c1410_55%,#140d09_100%)] px-6 pb-32 pt-20 text-center sm:pb-48 sm:pt-28">
        <div
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-24 h-[420px] w-[420px] -translate-x-1/2 rounded-full bg-[radial-gradient(circle,rgba(213,138,79,0.30),rgba(213,138,79,0)_62%)] blur-md"
        />
        <div className="relative mx-auto flex max-w-2xl flex-col items-center">
          <img
            src="/icon.svg"
            alt="The Copper mark: a copper coin overlapping an open ring"
            className="h-24 w-24 drop-shadow-[0_14px_30px_rgba(0,0,0,0.55)]"
          />
          <p className="mt-8 font-mono text-xs uppercase tracking-[0.32em] text-[#D58A4F]">
            Money tracker for your household
          </p>
          <h1 className="mt-4 font-display text-[2.5rem] font-semibold leading-[1.05] text-[#F6EDE3] [text-wrap:balance] min-[360px]:text-5xl sm:text-6xl">
            See what you spend, owe and have left.
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-[#C9B19A]">
            Add an expense in a few taps, on your own or with a partner. See card bills
            and loan payments before they’re due. We never see your data.
          </p>
          <div className="mt-9 flex flex-col items-center gap-3 sm:flex-row">
            <CopperButton to="/welcome" variant="solid">
              Get started <ArrowRight size={16} />
            </CopperButton>
            <CopperButton to="/demo" variant="ghost">
              Try with sample data
            </CopperButton>
          </div>
          <p className="mt-6 font-mono text-xs tracking-wide text-[#9A8674]">
            Free. No ads. No bank login.
          </p>
          <Link
            to="/welcome?restore"
            className="mt-3 text-sm text-[#C9B19A] underline decoration-[#C9B19A]/40 underline-offset-4 hover:text-[#F6EDE3]"
          >
            I have a backup
          </Link>
        </div>
      </section>

      {/* ── The app itself ── rises out of the hero: the same book on a laptop
          and a phone (the sample household; scripts/screenshots.mjs) ── */}
      <section className="relative z-10 -mt-24 px-6 sm:-mt-36" aria-label="Copper on a laptop and a phone">
        <div className="relative mx-auto max-w-5xl pb-10 sm:pb-16">
          <FullSize src="/screens/dashboard.webp">
            <img
              src="/screens/dashboard.webp"
              alt="Copper's dashboard: the total balance in dollars and euros, a water bill and a card bill waiting in To do, this month's spending by category, and the accounts"
              width={2560}
              height={1600}
              className="w-full rounded-xl border border-[#E7C9A8]/30 shadow-[0_30px_80px_-20px_rgba(20,13,9,0.55)] sm:w-[88%] sm:rounded-2xl"
            />
          </FullSize>
          <FullSize src="/screens/add-phone.webp">
            <img
              src="/screens/add-phone.webp"
              alt="Adding an expense on a phone: $18.50 typed on the keypad, with its account, date and a note"
              width={780}
              height={1688}
              className="absolute bottom-0 right-0 w-[34%] max-w-[260px] rounded-[1.4rem] border-[5px] border-[#1c1410] shadow-[0_24px_60px_-12px_rgba(20,13,9,0.6)] sm:rounded-[2rem] sm:border-[7px]"
            />
          </FullSize>
        </div>
        <p className="-mt-4 pb-6 text-center text-xs text-[#9A8674] sm:-mt-8">Tap a screenshot to see it full size.</p>
      </section>

      {/* ── What's owed ── cards, plans and loans, and the forecast they feed.
          Same made-up book as the other screenshots. ── */}
      <section className="bg-[#F4ECE1] px-6 py-20 sm:py-24" aria-labelledby="owed-heading">
        <div className="mx-auto grid max-w-5xl items-center gap-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-14">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.28em] text-[#B4682F]">
              Cards, plans &amp; loans
            </p>
            <h2 id="owed-heading" className="mt-3 font-display text-3xl font-semibold leading-tight text-[#2A1B12] sm:text-4xl">
              See what’s coming before it goes out.
            </h2>
            <p className="mt-5 text-base leading-relaxed text-[#5C4B3B]">
              Copper keeps up with what you owe: each card bill, every instalment still
              to come, and what your loans take each month. It puts them all in one
              forecast, next to your salary and rent.
            </p>
            <dl className="mt-8 space-y-5">
              {OWED.map((o) => (
                <div key={o.title} className="border-l-2 border-[#B4682F]/40 pl-4">
                  <dt className="font-display text-lg font-semibold text-[#2A1B12]">{o.title}</dt>
                  <dd className="mt-1 text-sm leading-relaxed text-[#6B5A49]">{o.desc}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-9">
              <CopperButton to="/welcome" variant="solid">
                Get started <ArrowRight size={16} />
              </CopperButton>
            </div>
          </div>
          <figure>
            <FullSize src="/screens/cashflow.webp">
              <img
                src="/screens/cashflow.webp"
                alt="The Cashflow forecast for the next 60 days: salary and rent, car loan payments, a card bill and the card’s instalments, with the balance after each"
                width={1056}
                height={1540}
                loading="lazy"
                className="ml-auto block w-full rounded-xl border border-[#EBDFD1] shadow-[0_18px_40px_-18px_rgba(51,36,26,0.35)] sm:w-[86%]"
              />
            </FullSize>
            {/* Tucked under the forecast's last row, the loan behind its payments. */}
            <FullSize src="/screens/loan.webp">
              <img
                src="/screens/loan.webp"
                alt="A car loan in Accounts: a third paid off, the monthly payment, payments left, the month it’s paid off and the interest to go"
                width={636}
                height={614}
                loading="lazy"
                className="relative -mt-3 block w-[66%] max-w-[260px] sm:w-[52%] rounded-xl border border-[#EBDFD1] shadow-[0_24px_50px_-14px_rgba(51,36,26,0.45)] sm:-mt-5"
              />
            </FullSize>
          </figure>
        </div>
      </section>

      {/* ── Shared ledger ── the other half of the premise: two people, one book ── */}
      <section className="relative overflow-hidden bg-[radial-gradient(120%_130%_at_80%_15%,#2c1d13_0%,#1c1410_55%,#140d09_100%)] px-6 py-16 sm:py-24">
        <div className="mx-auto flex max-w-3xl flex-col items-center text-center">
          {/* Two discs meeting in a bright overlap — the same idea as the mark,
              here standing for two people keeping one ledger. */}
          <div className="relative flex items-center justify-center" aria-hidden>
            <span className="block h-16 w-16 rounded-full bg-[radial-gradient(circle_at_35%_30%,#E7A05C,#9E5429)] shadow-[0_10px_30px_rgba(0,0,0,0.5)]" />
            <span className="-ml-6 block h-16 w-16 rounded-full bg-[radial-gradient(circle_at_65%_30%,#F3D8B8,#B4682F)] mix-blend-screen" />
          </div>
          <p className="mt-8 font-mono text-xs uppercase tracking-[0.32em] text-[#D58A4F]">
            Made for two
          </p>
          <h2 className="mt-4 font-display text-4xl font-semibold leading-[1.08] text-[#F6EDE3] [text-wrap:balance] sm:text-5xl">
            One set of finances, kept by two.
          </h2>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-[#C9B19A]">
            Whatever either of you adds, from either phone, shows up for both. Copper works
            just as well on your own.
          </p>
          <ol className="mt-11 grid gap-4 text-left sm:grid-cols-3">
            {SHARE_STEPS.map((s, i) => (
              <li
                key={s.title}
                className="rounded-2xl border border-[#E7C9A8]/15 bg-white/[0.03] p-5"
              >
                <span className="font-mono text-xs tracking-widest text-[#D58A4F]">
                  0{i + 1}
                </span>
                <h3 className="mt-2 font-display text-base font-semibold text-[#F6EDE3]">
                  {s.title}
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-[#B49A82]">{s.desc}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ── Budgets and reports ── two more views of the same made-up book ── */}
      <section className="mx-auto max-w-5xl px-6 pt-20 sm:pt-24">
        <div className="grid gap-10 sm:grid-cols-2 sm:gap-8">
          {SHOTS.map((s) => (
            <figure key={s.src}>
              <FullSize src={s.src}>
                <img
                  src={s.src}
                  alt={s.alt}
                  width={2048}
                  height={1280}
                  loading="lazy"
                  className="w-full rounded-xl border border-[#EBDFD1] shadow-[0_18px_40px_-18px_rgba(51,36,26,0.35)]"
                />
              </FullSize>
              <figcaption className="mt-4">
                <span className="font-display text-lg font-semibold text-[#2A1B12]">{s.title}</span>
                <span className="mt-1 block text-sm leading-relaxed text-[#6B5A49]">{s.desc}</span>
              </figcaption>
            </figure>
          ))}
        </div>
      </section>

      {/* ── Features ── a ledger of what Copper actually does ── */}
      <section className="mx-auto max-w-5xl px-6 py-20 sm:py-24">
        <div className="max-w-2xl">
          <p className="font-mono text-xs uppercase tracking-[0.28em] text-[#B4682F]">
            Also in Copper
          </p>
          <h2 className="mt-3 font-display text-3xl font-semibold leading-tight text-[#2A1B12] [text-wrap:balance] sm:text-4xl">
            Easy to keep up, and yours to keep.
          </h2>
        </div>

        <ul className="mt-12 grid gap-x-12 sm:grid-cols-2">
          {FEATURES.map((f) => (
            <li
              key={f.title}
              className="flex gap-4 border-t border-[#EBDFD1] py-6 first:border-t-0 sm:[&:nth-child(2)]:border-t-0"
            >
              <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#B4682F]/10 text-[#B4682F]">
                <f.icon size={20} strokeWidth={1.75} />
              </span>
              <div className="min-w-0">
                <h3 className="font-display text-lg font-semibold text-[#2A1B12]">{f.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-[#6B5A49]">{f.desc}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* ── How it's made ── the honest meaning of the mark (built with AI),
          and where every change can be checked ── */}
      <section className="border-y border-[#EBDFD1] bg-[#F4ECE1] px-6 py-20 sm:py-24" aria-labelledby="made-heading">
        <div className="mx-auto flex max-w-2xl flex-col items-center text-center">
          <img
            src="/icon.svg"
            alt=""
            aria-hidden
            className="h-16 w-16 drop-shadow-[0_8px_18px_rgba(168,95,44,0.25)]"
          />
          <h2 id="made-heading" className="mt-7 font-display text-3xl font-semibold text-[#2A1B12]">
            Built in the open.
          </h2>
          <p className="mt-5 text-base leading-relaxed text-[#5C4B3B]">
            Copper is built by one person working with an AI — the mark’s solid coin and
            open ring. Every change is public on{' '}
            <a href="https://github.com/ashishnitinpatil/copper" className="font-medium text-[#9E5429] underline underline-offset-2">
              GitHub
            </a>{' '}
            and listed in{' '}
            <Link to="/changelog" className="font-medium text-[#9E5429] underline underline-offset-2">
              What’s new
            </Link>
            .
          </p>
          <p className="mt-4 text-base leading-relaxed text-[#5C4B3B]">
            The AI is in how Copper is <em>built</em>, not in who sees your money. Copper never
            shows your entries to an AI, or to us.
          </p>
        </div>
      </section>

      {/* ── Questions ── what people ask before trying it ── */}
      <section className="mx-auto max-w-3xl px-6 py-20 sm:py-24" aria-labelledby="faq-heading">
        <p className="font-mono text-xs uppercase tracking-[0.28em] text-[#B4682F]">Before you start</p>
        <h2 id="faq-heading" className="mt-3 font-display text-3xl font-semibold leading-tight text-[#2A1B12] sm:text-4xl">
          Questions people ask
        </h2>
        <div className="mt-8 divide-y divide-[#EBDFD1] border-y border-[#EBDFD1]">
          {FAQ.map((f) => (
            <details key={f.q} className="group py-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-display text-lg font-semibold text-[#2A1B12] [&::-webkit-details-marker]:hidden">
                {f.q}
                <span aria-hidden className="text-[#B4682F] transition group-open:rotate-45">+</span>
              </summary>
              <p className="mt-2 text-[15px] leading-relaxed text-[#5C4B3B]">
                {f.a}
                {f.link && (
                  <>
                    {' '}
                    <Link to={f.link.to} className="font-medium text-[#9E5429] underline underline-offset-2">
                      {f.link.label}
                    </Link>
                  </>
                )}
              </p>
            </details>
          ))}
        </div>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: FAQ_DATA }} />
      </section>

      {/* ── Closing CTA ── bookends the hero ── */}
      <section className="bg-[radial-gradient(120%_130%_at_80%_20%,#2c1d13_0%,#1c1410_60%,#140d09_100%)] px-6 py-20 text-center sm:py-24">
        <p className="mx-auto max-w-md text-lg text-[#C9B19A] [text-wrap:balance]">
          Takes a minute to set up.
        </p>
        <div className="mt-8 flex justify-center">
          <CopperButton to="/welcome" variant="solid">
            Get started <ArrowRight size={16} />
          </CopperButton>
        </div>
        <footer className="mt-16 flex flex-col items-center gap-3 font-mono text-xs tracking-wide text-[#7A6551]">
          <span className="flex items-center gap-2">
            <img src="/icon.svg" alt="" aria-hidden className="h-4 w-4 opacity-80" />
            Copper — a free, private money tracker
          </span>
          <span className="flex flex-wrap justify-center gap-x-4 gap-y-2">
            <Link to="/for-couples" className="hover:text-[#33241A]">For couples</Link>
            <Link to="/import-csv" className="hover:text-[#33241A]">Importing a CSV</Link>
            <Link to="/privacy" className="hover:text-[#33241A]">Privacy</Link>
            <Link to="/terms" className="hover:text-[#33241A]">Terms</Link>
            <Link to="/changelog" className="hover:text-[#33241A]">What’s new</Link>
          </span>
        </footer>
      </section>
    </main>
  );
}
