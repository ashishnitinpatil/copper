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
    date: '1 January 2027',
    groups: [
      {
        title: 'Budgets',
        items: [
          'Budgets now show how much is left, and how many days are left in the month. Tap one to see what was spent.',
          'A budget for a sub-category is no longer counted twice in the total when its main category has a budget too.',
          'Each category has one budget, and a budget you remove can be brought back with Undo.',
        ],
      },
      {
        title: 'Tags',
        items: [
          'Pick or make a tag while you’re adding an expense, right beside the note. It stays on for the next entry, and you can see that it does.',
          'Repeating entries keep their tags each time, and you can tag everything in Add several at once.',
          'For a trip with dates, pick which entries from those days were part of it, instead of tagging all of them, rent included.',
          'Tap an entry in a tag to open it, see what’s left of a tag’s budget, and bring back tags you’ve archived.',
        ],
      },
      {
        title: 'Add several',
        items: ['On tablets and small laptops, the list now fits the screen instead of running off its side.'],
      },
      {
        title: 'Importing a CSV file',
        items: [
          'Bring in a spreadsheet, your bank’s download or another app’s export from Settings › Your data. It needs only a date and an amount, and there’s a template to start from.',
          'An import now adds to what you have: you pick the account for each, and rows already in Copper are left out.',
          'It takes the place of the Monefy import.',
        ],
      },
      {
        title: 'Getting started',
        items: [
          'Want to show someone Copper without showing your own money? copper.ashishnitinpatil.com/demo opens it with a made-up household’s. Nothing in it is saved or mixed with yours.',
          'Setting up is now one short screen, and then you add your first expense. Already have a book, or joining your partner? Sign in with Google from there.',
          'For a credit card, you now enter what you owe as a plain amount, with no minus. Cards you already have keep their balance.',
        ],
      },
      {
        title: 'Home page',
        items: [
          'The home page now says plainly what Copper does, in a clearer order and with new screenshots, budgets included.',
          'Using an AI assistant? Point it at copper.ashishnitinpatil.com/llms.txt, give it a statement or receipts, and paste the list it gives back into Copper.',
        ],
      },
    ],
  },
  {
    date: '27 December 2026',
    groups: [
      {
        title: 'Dashboard',
        items: [
          'On phones, “At a glance” and To do now appear sooner when you open Copper.',
        ],
      },
      {
        title: 'Sync',
        items: [
          'If your Google sign-in runs out in the middle of a sync, Copper renews it and tries again by itself, instead of showing the sync as failed.',
        ],
      },
      {
        title: 'Fixes',
        items: [
          'You can now enter 0 as the bank’s bill for a card, for a statement where the bank asks for nothing.',
        ],
      },
    ],
  },
  {
    date: '26 December 2026',
    groups: [
      {
        title: 'Accounts',
        items: [
          'All your instalment plans in one place: purchases you pay off monthly, balance transfers, and card bills you split into monthly payments, across every card. See how much is still owed, what they cost you a month, when your last plan finishes, and any interest and fees still to come. Open a plan to see its month-by-month schedule, or to record paying it off early.',
          'The Credit cards total now shows how much of it comes from instalment plans. This money was already part of your card balances, so your total hasn’t changed.',
        ],
      },
      {
        title: 'Reports',
        items: [
          'Reports now opens with what you spent and earned in the period, the difference, and how your spending compares with the period before. No need to press Compare for that.',
          'Switch By category between Spending and Income to see where your money comes from, not just where it goes.',
          'Pick one account to see it like a statement: money in, money out and the difference, including money moved to and from your other accounts. The categories and Monthly trend then show that account only.',
        ],
      },
    ],
  },
  {
    date: '25 December 2026',
    groups: [
      {
        title: 'Transactions',
        items: [
          'Sort your entries by Largest first, as well as newest first. Amounts in other currencies are compared at your exchange rates, and a loan payment counts with its interest. Across all accounts, moving money between your own accounts is left out; pick one account to see its transfers too.',
        ],
      },
      {
        title: 'On phones',
        items: [
          'Accounts now sits in the bottom menu instead of Cashflow, which is under More. What’s due already shows on the Dashboard and in Transactions.',
        ],
      },
      {
        title: 'Fixes',
        items: [
          'On phones, tapping a “?” (like the one beside Total balance) shows its tip on screen again, just above the menu.',
          '“Load more” on Transactions no longer disappears when a loan payment is in the list.',
        ],
      },
      {
        title: 'Sync',
        items: [
          'Saving your book to Google Drive now shows a percentage as it goes, just like downloading does. You’ll see it in Settings → Sync & sharing, and on the screen where you join a shared book.',
        ],
      },
    ],
  },
  {
    date: '20 December 2026',
    groups: [
      {
        title: 'Dashboard',
        items: [
          'Your balance now appears the instant Copper opens. It shows your last known figures, which pulse gently until the latest ones load a moment later.',
        ],
      },
      {
        title: 'Accounts',
        items: [
          'Each group on the Accounts page now shows what its accounts add up to, for example all your cards together. Tap “Cards” or “Bank” to see just that total.',
        ],
      },
      {
        title: 'Credit cards',
        items: [
          'A card’s bill is now the same on every screen. Cashflow used to count only what you spent since the last statement. Now it counts the full bill, including anything still unpaid from before, just as To do and Pay bill already did.',
          'Paying part of a bill no longer marks it paid. To do shows what’s left, and Pay fills in that amount. A bill that showed as paid may now show what’s left. Pay the rest, or enter the bank’s amount if Copper’s was wrong.',
          'If the bank’s bill differs from Copper’s, tap “Bank billed a different amount?” on the bill and enter the bank’s figure (on the Accounts page, also for a card Copper shows no bill for). Copper then uses it in To do, Pay bill and Cashflow, and shows the gap. If the bank’s amount is higher (fees, interest), one tap adds the difference to the card.',
        ],
      },
      {
        title: 'Sync',
        items: [
          'Sync no longer re-downloads your data when nothing has changed on another device, and adding an entry no longer flashes “Syncing” each time. New entries still upload to Google Drive in the background.',
        ],
      },
    ],
  },
  {
    date: '17 December 2026',
    groups: [
      {
        title: 'Dashboard',
        items: [
          'Your total balance is back at the top, with “At a glance” right under it, so the most important numbers show up first. “To do” comes next: beside your accounts on a wide screen, under “At a glance” on a phone.',
        ],
      },
      {
        title: 'Adding entries',
        items: [
          'You can now use “Ask me first” when adding an entry too. Set how often it repeats, then tick “Ask me first”. Today’s entry is added now; each later one waits in To do until you add or skip it.',
          'When you take cash out of a card, or move money out of it, on the Add page, you can now choose “Pay in instalments” right there, like you already could for a purchase.',
        ],
      },
      {
        title: 'Credit cards',
        items: [
          'Every card now has “Pay bill”, even when the bill looks paid, for an extra payment or one you made by accident.',
          '“Pay in instalments…” now shows on every card with money owed, not only cards with a bill due. You can spread any amount, up to the total you owe on the card.',
        ],
      },
    ],
  },
  {
    date: '16 December 2026',
    groups: [
      {
        title: 'Credit cards',
        items: [
          'Turned some or all of a card bill into monthly instalments with your bank? Tap “Pay in instalments…” under the bill in Accounts. The bill then asks only for what you didn’t convert, and each later statement asks for one instalment plus any fee and interest. What you owe on the card stays the same.',
        ],
      },
      {
        title: 'Repeating entries',
        items: [
          'A repeating entry can now ask you first. This suits money that comes or goes regularly but changes in amount, like a salary or paying a cook or driver. On its day it waits in a new “To do” list, where you add it with the real amount, or skip it for that time. Until then it still counts in Cashflow. Turn it on with “Ask me first” when you set up or edit a repeating entry.',
        ],
      },
      {
        title: 'Dashboard',
        items: [
          'The Dashboard is shorter, so there’s less to scroll. On a phone it shows your top three spending categories, four accounts and your five latest transactions, each with a link to the full list.',
          'On a wide screen it uses two columns, so you can see more.',
          'Budgets are now on one card. It shows the three closest to their limit, plus any you’ve gone over, with a link to all your budgets. It replaces the separate “Over budget” and “Budget progress” cards.',
          '“To do”, at the top of the Dashboard, lists what needs you: repeating entries waiting to be added or skipped, and card bills not paid yet. Transactions shows the waiting entries at the top too.',
          'The total balance card is shorter: if you use one currency, your account count now sits beside “Total balance”.',
        ],
      },
      {
        title: 'Fixes',
        items: [
          'On a phone, choosing from a list (or closing it with Back) now leaves the page where it was, instead of scrolled up.',
          'Entries waiting in “To do” could show their amount with two minus signs.',
          'Importing from Monefy now recognises accounts named “Checking” or “Current account” as bank accounts, so they’re included in your Cashflow forecast.',
        ],
      },
    ],
  },
  {
    date: '13 December 2026',
    groups: [
      {
        title: 'Credit cards',
        items: [
          'When you add spending on a card, you can tick “Pay in instalments” and set up the monthly plan straight away.',
          'An instalment plan is now saved together with its purchase, so there’s just one Save.',
          'The processing fee (the one-off charge some banks make for instalments) now shows on the card the day the plan starts, as your bank charges it. Plans you set up earlier keep showing it on their first statement.',
        ],
      },
      {
        title: 'Website',
        items: ['The home page now covers everything Copper does: spending, accounts, cards, loans and budgets.'],
      },
    ],
  },
  {
    date: '12 December 2026',
    groups: [
      {
        title: 'UI fixes',
        items: [
          'Pop-up messages, like “Undo”, “Saved” and “New version available”, now look and work the same everywhere.',
          'Clearer wording on this page.',
        ],
      },
    ],
  },
  {
    date: '11 December 2026',
    groups: [
      {
        title: 'UI fixes',
        items: [
          'If you open Copper in a second tab or window, you stay signed in, even with “Trust this device” turned off. Closing the browser still signs you out.',
          'The messages about updates now look and work alike.',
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
          'Reload on “New version available” now works in every open tab. It says “Updating…” while it works.',
          'After an update, a short message links to this page.',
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
          'Fixed: an entry saved while Copper was in the middle of syncing could take up to a week to show on your other devices. It now goes straight away.',
          'If you and your partner save at the same moment, both entries are kept. Copper waits a moment, then finishes syncing.',
          'Syncing is quicker when nothing has changed, so Copper doesn’t slow you down while it checks.',
        ],
      },
      {
        title: 'Faster',
        items: [
          'Saving an entry is instant, even straight after opening Copper. The first save used to wait a second or two behind the page loading.',
          'Transactions opens with its list straight away, and coming back to it with nothing changed shows the page at once without loading it again.',
          'Pages open faster: your entries appear first, then the totals and what’s coming up.',
          'The sync bar only shows when there’s something to send or receive, not every time Copper checks.',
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
          'Deleting an entry or transfer that’s being paid in instalments now asks you first, because it cancels the remaining instalments.',
          'When your Google sign-in has expired, Settings now shows only Reconnect, instead of a Sync now button that wouldn’t work.',
          'Sync details no longer shows a sync as still running when it has already stopped.',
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
          'Copper no longer gets stuck on “Syncing”. If Google Drive doesn’t respond, it gives up after 30 seconds and tries again.',
          'Adding and editing entries stays quick while syncing, even with years of entries.',
          'When Google Drive can’t be reached, every page says so, with a Try now button for when your connection is back.',
          'You can stop a sync that’s taking too long, from Settings or the catch-up message. Copper syncs again when you tap Sync now, or next time you open it.',
          'Settings has a new Sync details: a short log of recent syncs, for when something seems slow or stuck.',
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
          'Link previews now explain what Copper is. If you clear Copper’s data from a device, it shows the home page again.',
          'When the Review page suggests two entries might be duplicates, it now shows each one’s category and account so you can compare them.',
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
        Copper is improved a little at a time, and every change is listed here, newest first. It’s open source, so
        anyone can see exactly what changed on <a href={REPO}>GitHub</a>.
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
