import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

// Public Privacy and Terms pages. Brand-fixed colours like the Landing page, so
// they read the same for everyone, signed in or not. Keep every statement true
// to what the code does — Google's verification reviewers read this.

const UPDATED = '20 October 2026';
const OWNER = 'Ashish Patil';
// The contact address is only put together when someone clicks, so it's never
// in the page or the code as one string — scrapers can't harvest it.
const CONTACT = { user: 'copper', domain: 'ashishnitinpatil', tld: 'com' };

/** A link that builds the address on click, opens the mail app, then shows it for copying. */
function ContactLink({ children, className }: { children: ReactNode; className?: string }) {
  const [email, setEmail] = useState('');
  return (
    <a
      href="#contact"
      className={className}
      onClick={(e) => {
        e.preventDefault();
        const address = `${CONTACT.user}@${CONTACT.domain}.${CONTACT.tld}`;
        setEmail(address);
        window.location.href = `mailto:${address}`;
      }}
    >
      {email || children}
    </a>
  );
}

/** Sets the browser tab title (and what search results show) for a page. */
function usePageTitle(title: string) {
  useEffect(() => {
    const before = document.title;
    document.title = title;
    return () => {
      document.title = before;
    };
  }, [title]);
}
const SITE = 'copper.ashishnitinpatil.com';

// Set by the app once someone uses Copper on this device (AppShell); read
// without opening the book, so first-time visitors don't wait for it.
export function returning(): boolean {
  try {
    return !!localStorage.getItem('copper-returning');
  } catch {
    return false;
  }
}

/** The shell of Copper's public reading pages: Privacy, Terms and the guides. */
export function LegalPage({ title, updated = UPDATED, children }: { title: string; updated?: string; children: ReactNode }) {
  usePageTitle(`${title} · Copper`);
  return (
    <main className="min-h-full bg-[#FBF7F2] px-5 py-12 text-[#33241A] sm:py-16">
      <article className="mx-auto max-w-2xl">
        <div className="flex items-center justify-between gap-4">
          <Link to="/" className="inline-flex items-center gap-2 font-display text-lg font-semibold text-[#33241A]">
            <img src="/icon.svg" alt="" aria-hidden className="h-6 w-6" />
            Copper
          </Link>
          {/* Someone who already uses Copper here came to read; this takes them back. */}
          {returning() && (
            <Link
              to="/dashboard"
              className="rounded-full bg-[#33241A] px-4 py-1.5 text-sm font-medium text-[#F6EDE3] transition hover:bg-[#4A3728]"
            >
              Open Copper →
            </Link>
          )}
        </div>
        <h1 className="mt-10 font-display text-4xl font-semibold leading-tight">{title}</h1>
        <p className="mt-2 font-mono text-xs uppercase tracking-[0.2em] text-[#9A7B5F]">Last updated {updated}</p>
        <div className="mt-8 space-y-8 text-[15px] leading-relaxed text-[#4A3728] [&_a]:font-medium [&_a]:text-[#9E5429] [&_a]:underline [&_a]:underline-offset-2 [&_h2]:mb-2 [&_h2]:font-display [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-[#33241A] [&_li]:mt-1.5 [&_p+p]:mt-3 [&_ul+p]:mt-3 [&_ul]:list-disc [&_ul]:pl-5">
          {children}
        </div>
        <footer className="mt-14 flex flex-wrap gap-x-5 gap-y-2 border-t border-[#E7D6C3] pt-6 text-sm text-[#7A6551]">
          <Link to="/" className="hover:text-[#33241A]">Home</Link>
          <Link to="/for-couples" className="hover:text-[#33241A]">For couples</Link>
          <Link to="/from-monefy" className="hover:text-[#33241A]">Moving from Monefy</Link>
          <Link to="/privacy" className="hover:text-[#33241A]">Privacy</Link>
          <Link to="/terms" className="hover:text-[#33241A]">Terms</Link>
          <Link to="/changelog" className="hover:text-[#33241A]">What’s new</Link>
          <ContactLink className="hover:text-[#33241A]">Contact</ContactLink>
        </footer>
      </article>
    </main>
  );
}

export function Privacy() {
  return (
    <LegalPage title="Privacy">
      <section>
        <p className="text-lg text-[#33241A]">
          Copper keeps nothing on a server. What you enter stays in your browser and, if you turn on
          sync, in your own Google Drive. We can&rsquo;t see your book, and we don&rsquo;t want to.
        </p>
      </section>

      <section>
        <h2>What stays on your device</h2>
        <p>
          Your accounts, transactions, categories, budgets, settings and change history are stored in
          your browser&rsquo;s local storage on the device you use. Nothing is sent to us. Copper has no
          analytics, no advertising and no tracking cookies.
        </p>
      </section>

      <section>
        <h2>If you sign in with Google</h2>
        <p>Signing in is optional. If you do, Copper asks Google for:</p>
        <ul>
          <li>
            <strong>Your name, email address and profile picture</strong> — to show who is signed in, and
            to label the changes you make in the Activity history with your first name.
          </li>
          <li>
            <strong>Access to the Drive files Copper creates or that you choose</strong> (the{' '}
            <code>drive.file</code> permission) — to save your book and its backups in a{' '}
            &ldquo;Copper Expense Tracker&rdquo; folder in your Drive and keep your devices in sync.
            Copper can&rsquo;t see any other files in your Drive.
          </li>
        </ul>
        <p>
          Your book goes straight between your browser and Google Drive. Your sign-in is remembered on
          your device only — for this browser session, or until you sign out if you choose &ldquo;Trust
          this device&rdquo;.
        </p>
        <p>
          <strong>Staying signed in.</strong> Google&rsquo;s access passes last an hour. So you don&rsquo;t
          have to sign in again every hour, Copper&rsquo;s sign-in helper — a small piece of code
          running on Cloudflare at {SITE} — swaps Google&rsquo;s one-time sign-in code for a longer-lived
          &ldquo;refresh token&rdquo; and hands it back to your device in an encrypted cookie that only
          the helper can read. When the app needs a new hourly pass, it sends that cookie to the helper,
          which asks Google for one. The helper keeps no record of you or your tokens, and your book
          never passes through it.
        </p>
        <p>
          Copper&rsquo;s use and transfer of information received from Google APIs adheres to the{' '}
          <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noreferrer">
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements. That information is used only to provide Copper&rsquo;s
          features to you. It is never sold, used for advertising, or shared with anyone.
        </p>
      </section>

      <section>
        <h2>Google user data at a glance</h2>
        <ul>
          <li>
            <strong>Accessed:</strong> your name, email address and profile picture; and only the Drive
            files Copper creates or that you pick.
          </li>
          <li>
            <strong>Used for:</strong> showing who is signed in, labelling your changes, and saving and
            syncing your book. Nothing else — no advertising, profiling or AI training.
          </li>
          <li>
            <strong>Stored:</strong> your profile and an encrypted sign-in cookie in your browser on your
            device; your book, its backups and your first name in your own Google Drive. Never on any
            server of ours.
          </li>
          <li>
            <strong>Shared:</strong> with no one, except people you yourself share your book with through
            Google Drive.
          </li>
          <li>
            <strong>Kept:</strong> until you sign out on that device, erase it, or delete the files in
            your Drive. Removing Copper&rsquo;s access in your Google Account ends it on every device.
            We hold no copy, so there is nothing for us to keep or delete.
          </li>
        </ul>
      </section>

      <section>
        <h2>Security</h2>
        <p>
          Copper talks to Google over encrypted HTTPS connections — directly from your browser, apart
          from the sign-in helper&rsquo;s token requests described above. Backup files
          you download can be locked with a password (AES-GCM encryption); without that password nobody,
          including us, can open them.
        </p>
      </section>

      <section>
        <h2>Sharing a book</h2>
        <p>
          If you share your book with someone through Google Drive, they can see everything in it —
          including your first name and device names next to the changes you made. Sharing is always
          something you start, and you can stop it in Google Drive.
        </p>
      </section>

      <section>
        <h2>Hosting</h2>
        <p>
          The Copper app and its sign-in helper are served by Cloudflare. Like any web host, Cloudflare
          may briefly process technical details such as your IP address to deliver the site and protect
          it from abuse. Google&rsquo;s sign-in screens are covered by{' '}
          <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">
            Google&rsquo;s privacy policy
          </a>
          .
        </p>
      </section>

      <section>
        <h2>Deleting your data</h2>
        <ul>
          <li>On a device: Settings › Your data › Erase this device.</li>
          <li>In Google Drive: delete the &ldquo;Copper Expense Tracker&rdquo; folder.</li>
          <li>
            To remove Copper&rsquo;s access to your Google account, visit{' '}
            <a href="https://myaccount.google.com/permissions" target="_blank" rel="noreferrer">
              your Google account&rsquo;s third-party access page
            </a>
            .
          </li>
        </ul>
      </section>

      <section>
        <h2>Children</h2>
        <p>Copper isn&rsquo;t directed at children under 13.</p>
      </section>

      <section>
        <h2>Changes and contact</h2>
        <p>
          If this policy changes, the new version will appear here with a new date. Questions?{' '}
          <ContactLink>Email us</ContactLink>.
        </p>
      </section>
    </LegalPage>
  );
}

export function Terms() {
  return (
    <LegalPage title="Terms">
      <section>
        <p className="text-lg text-[#33241A]">
          Copper is free to use. These terms are short on purpose.
        </p>
      </section>

      <section>
        <h2>Using Copper</h2>
        <p>
          You can use Copper at {SITE} for free, for personal or any other lawful purpose. Your data is
          yours: it lives on your devices and in your own Google Drive, and you can export or delete it
          at any time.
        </p>
        <p>
          You&rsquo;re responsible for your own book — keeping backups, and deciding who you share it
          with. Copper is a record-keeping tool, not financial, tax or legal advice.
        </p>
      </section>

      <section>
        <h2>The software licence</h2>
        <p>
          Copper&rsquo;s software is released under the MIT License. You may use, copy, change, share and
          even sell it, as long as you keep the copyright notice and licence text below with every copy
          or substantial part you pass on.
        </p>
        <pre className="mt-4 whitespace-pre-wrap rounded-xl border border-[#E7D6C3] bg-white/60 p-4 font-mono text-xs leading-relaxed text-[#4A3728]">
          {/* Reflow each paragraph so it wraps cleanly on narrow screens. */}
          {MIT_LICENSE.replace(/(?<!\n)\n(?!\n)/g, ' ')}
        </pre>
      </section>

      <section>
        <h2>No warranty</h2>
        <p>
          Copper is provided &ldquo;as is&rdquo;, without warranty of any kind, as the licence above
          says. To the extent the law allows, {OWNER} isn&rsquo;t liable for lost data, wrong figures or
          any other loss from using it. The hosted app may change, pause or stop at any time — your data
          stays with you either way.
        </p>
      </section>

      <section>
        <h2>Contact</h2>
        <p>
          Questions? <ContactLink>Email us</ContactLink>. See also the{' '}
          <Link to="/privacy">privacy policy</Link>.
        </p>
      </section>
    </LegalPage>
  );
}

export const MIT_LICENSE = `MIT License

Copyright (c) 2026 ${OWNER}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;
