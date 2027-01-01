import { Link } from 'react-router-dom';
import { LegalPage } from './Legal';

// Public guides for what people search for when they're looking for something
// like Copper. Same rule as Privacy and Terms: every sentence true to the code.

const UPDATED = '12 November 2026';

export function ForCouples() {
  return (
    <LegalPage title="A shared expense tracker for couples" updated={UPDATED}>
      <p>
        Copper started as a way for two people to keep one record of their household money: every coffee, grocery run
        and bill, entered from whichever phone was handy, and seen by both. It’s free, with no ads,
        and the book lives in your own Google Drive, not on a company’s server.
      </p>

      <section>
        <h2>How sharing works</h2>
        <ul>
          <li>Each of you signs in with your own Google account. There’s no shared password to pass around.</li>
          <li>
            One of you shares the book with the other’s Google account from Copper’s settings and sends them the link.
          </li>
          <li>The other opens the link, signs in and picks the book once. From then on you both write to the same book.</li>
        </ul>
        <p>
          An entry goes up to your shared book a few seconds after it’s made, and the other phone picks it up when
          Copper is opened, or within a few minutes if it’s already open. Offline, it keeps working and catches up when
          the connection is back.
          If you both change the same entry, the change made last is the one kept; everything else from both of you is
          merged.
        </p>
      </section>

      <section>
        <h2>Knowing who did what</h2>
        <p>
          The Activity page lists every change and who made it: what was added, edited or deleted, and when. A deleted
          entry can be brought back from there. It answers “did you already add the electricity bill?” without
          asking.
        </p>
      </section>

      <section>
        <h2>What you can keep together</h2>
        <ul>
          <li>Accounts for cash, bank accounts, cards and loans, each in its own currency.</li>
          <li>Categories and tags you both use, with monthly budgets for the ones you want to watch.</li>
          <li>Reports by month, quarter or year, and a cashflow forecast of where your balances are heading.</li>
          <li>
            Many entries at once: paste a bank statement or a spreadsheet, and Copper points out the rows that are
            already in, so you can find what neither of you added.
          </li>
        </ul>
      </section>

      <section>
        <h2>Worth knowing first</h2>
        <ul>
          <li>Everything in a shared book is visible to both of you. Copper has no private accounts inside a book.</li>
          <li>
            Copper keeps track of money; it doesn’t split bills or work out who owes whom. It suits couples who share
            their spending, rather than housemates settling up.
          </li>
          <li>The book is a file in the Google Drive of whoever created it, shared with the other like any Drive file.</li>
        </ul>
      </section>

      <p>
        <Link to="/welcome">Start your book</Link> · <Link to="/privacy">How your data is handled</Link>
      </p>
    </LegalPage>
  );
}

export function ImportGuide() {
  return (
    <LegalPage title="Importing a CSV file" updated={UPDATED}>
      <p>
        Have your spending in a spreadsheet, a bank’s download or another app? Save it as a CSV file and Copper can bring
        it in: entries, accounts, categories and transfers. You see what it found before anything is saved.
      </p>

      <section>
        <h2>What the file needs</h2>
        <ul>
          <li>
            <strong>Date</strong>, like 2026-11-08 or 8 Nov 2026. If 03/04 could be March or April, Copper asks.
          </li>
          <li>
            <strong>Amount</strong>. Or two columns, <strong>Money out</strong> and <strong>Money in</strong> (Debit and
            Credit work too).
          </li>
        </ul>
      </section>

      <section>
        <h2>What you can add</h2>
        <ul>
          <li>
            <strong>Type</strong>: expense, income or transfer. Without it, a minus means money out, and if nothing has a
            minus, everything is spending.
          </li>
          <li>
            <strong>Account</strong>: where it was paid from or received. Without it, entries go to your main account.
          </li>
          <li>
            <strong>To account</strong>: for a transfer, where the money went.
          </li>
          <li>
            <strong>Category</strong>, <strong>Note</strong>, and <strong>Currency</strong> (like USD).
          </li>
        </ul>
        <p>The order of the columns doesn’t matter, and Copper ignores any others.</p>
      </section>

      <section>
        <h2>How to import it</h2>
        <ul>
          <li>
            <Link to="/welcome">Set up Copper</Link> first if you haven’t, then open Settings › Your data › Import CSV. You
            can download a template there.
          </li>
          <li>
            Choose the file. Copper shows the first few entries as it reads them, and you pick which of your accounts each
            one goes to, or make a new one.
          </li>
          <li>
            Rows that are already in Copper are left out. Ones that look the same but are a few days apart, like a card
            payment the bank posted later, are left out too unless you say otherwise.
          </li>
          <li>Card companies sometimes show purchases as plus and payments as minus. One tick turns them round.</li>
          <li>
            If you sync through Google Drive, Copper keeps a copy of your book from just before the import, so you can
            go back if something looks wrong.
          </li>
        </ul>
      </section>

      <section>
        <h2>If your file looks different</h2>
        <p>
          Give it to an AI assistant along with the template, and ask it to match them. The company behind your AI sees
          whatever you give it. For just a few rows, paste them into Add › Add several instead.
        </p>
      </section>
    </LegalPage>
  );
}
