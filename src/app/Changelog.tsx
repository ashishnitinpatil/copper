import { LegalPage } from './Legal';

// What changed in each release, newest first. One entry per deploy, written for
// the people using Copper: what changed and why it matters, not how. Small fixes
// share one "UI fixes" or "Bug fixes" line. History starts at the first release
// with this page; it isn't backfilled.

const REPO = 'https://github.com/ashishnitinpatil/copper';

interface Release {
  date: string;
  groups: { title: string; items: string[] }[];
}

const RELEASES: Release[] = [
  {
    date: '11 December 2026',
    groups: [
      {
        title: 'UI fixes',
        items: [
          'A new tab, or the installed app opened next to one, stays signed in without “Trust this device”. Your sign-in is forgotten when you close the browser.',
          'The update notices read alike: one button for the thing to do, one word to dismiss.',
        ],
      },
    ],
  },
  {
    date: '10 December 2026',
    groups: [
      {
        title: 'UI fixes',
        items: [
          'Reload on the “New version available” notice works in every tab, including one opened with a hard refresh or one where another tab already updated. It says “Updating…” while it works.',
          'After an update, a short note links to what’s new.',
        ],
      },
    ],
  },
  {
    date: '9 December 2026',
    groups: [
      {
        title: 'Sync',
        items: [
          'An entry saved at the moment a sync was comparing the whole book could stay on this device until the weekly check. It now goes up with that sync.',
          'When two devices save the shared book at the same moment, Copper no longer writes over the other’s changes: it waits and tries again.',
          'A sync with nothing new does half the work it did, so pages and saves wait less while one runs.',
        ],
      },
      {
        title: 'Faster',
        items: [
          'Saving an entry is instant, even straight after opening Copper. The first save used to wait a second or two behind the page loading.',
          'Transactions opens with its list straight away, and coming back to it with nothing changed shows the page at once without loading it again.',
          'Each page loads what you see first, then its totals and what’s coming up.',
          'The sync bar shows only when there’s something to bring in or send, not for every quick check for news.',
        ],
      },
      {
        title: 'Upcoming',
        items: [
          'Upcoming in Transactions no longer lists card bills: a bill pays for entries already there. Bills stay in Cashflow and on the card.',
        ],
      },
      {
        title: 'UI fixes',
        items: [
          'Deleting an entry or transfer that’s being paid in instalments asks first, since it ends the plan.',
          'With the Google sign-in expired, Settings shows only Reconnect, not a Sync now that couldn’t work.',
          'Sync details says “Running…” only for the sync this tab is running; one left unfinished elsewhere says so.',
        ],
      },
    ],
  },
  {
    date: '5 December 2026',
    groups: [
      {
        title: 'Sync',
        items: [
          'A device that hasn’t synced for a week or more catches up in seconds rather than minutes, and shows how far along it is while it does.',
          'Copper no longer gets stuck on “Syncing”: a request Google Drive doesn’t answer is dropped after 30 seconds and tried again.',
          'Adding and editing entries stays responsive while a sync runs, even on a book with years of history.',
          'When Google Drive can’t be reached, every page says so, with a Try now button for when your connection is back.',
          'Stop syncing, in Settings and on the catch-up notice. Copper syncs again when you tap Sync now, or next time you open it.',
          'Sync details in Settings: this device’s last 20 syncs, step by step, so a slow or stuck sync can be seen rather than guessed at.',
        ],
      },
      {
        title: 'Upcoming and Cashflow',
        items: [
          'Upcoming in Transactions now lists payments that are due but aren’t entries yet: loan EMIs, card bills, card instalments and repeating entries, each with a link to where it’s set up.',
          'Cashflow’s card bills start folded, with what’s due in one line.',
          'Dates read Today, Yesterday and Tomorrow; any other day by its date.',
        ],
      },
      {
        title: 'UI fixes',
        items: [
          'Back on a phone closes an open dropdown instead of leaving the page.',
          'Link previews say what Copper is, and a device whose book is gone shows the landing page again.',
          'Review shows both entries of a possible duplicate with their category and account.',
          'The instalment plan form on an entry fits a phone screen.',
          'The home page says plainly how Copper is built, with links to its code and to this page.',
        ],
      },
    ],
  },
];

export function Changelog() {
  return (
    <LegalPage title="What’s new" updated={RELEASES[0].date}>
      <p>
        Copper changes often. Each release is listed here, newest first. Copper is open source: every change, down to
        the line, is on <a href={REPO}>GitHub</a>.
      </p>
      {RELEASES.map((r) => (
        <section key={r.date} aria-label={r.date}>
          <h2>{r.date}</h2>
          {r.groups.map((g) => (
            <div key={g.title} className="mt-4">
              <h3 className="font-medium text-[#33241A]">{g.title}</h3>
              <ul>
                {g.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </LegalPage>
  );
}
