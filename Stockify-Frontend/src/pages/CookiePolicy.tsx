import { Link } from "react-router-dom";
import { useState } from "react";

export default function CookiePolicy() {
  const [message, setMessage] = useState("");
  const handleClearConsent = () => {
    try {
      localStorage.removeItem("paperbull_cookie_consent");
      setMessage("Preference cleared. You’ll be asked again when you leave this page.");
    } catch {
      setMessage("Could not clear your preference. Check your browser’s storage settings.");
    }
  };

  return (
    <>
      <div className="legal-intro">
        <p>
          This Cookie Policy explains how <strong>PaperBull India</strong> uses cookies and similar
          browser storage technologies on{" "}
          <a href="https://stockifyindia.app" target="_blank" rel="noreferrer">
            stockifyindia.app
          </a>
          . This policy should be read alongside our{" "}
          <Link to="/legal#privacy">Privacy Policy</Link>.
        </p>
      </div>

      <details id="what-are-cookies" open>
        <summary>1. What Are Cookies?</summary>
        <p>
          Cookies are small text files that are placed on your device (computer, tablet, or mobile)
          when you visit a website. They are widely used to make websites work efficiently and to
          provide information to website operators.
        </p>
        <p>
          PaperBull also uses similar storage technologies such as <strong>localStorage</strong> and
          <strong> sessionStorage</strong> to provide a seamless experience. This policy covers all
          such technologies.
        </p>
      </details>

      <details id="how-we-use-cookies">
        <summary>2. How We Use Cookies</summary>
        <p>We use cookies and storage technologies for the following purposes:</p>
        <div className="legal-cookie-categories">
          <div className="legal-cookie-category essential">
            <div className="legal-cookie-category-header">
              <span className="legal-cookie-category-badge">Essential</span>
              <span>Always Active</span>
            </div>
            <p>
              These cookies are strictly necessary for PaperBull to function. Without them, you cannot
              log in, maintain a session, or use the trading features. They cannot be disabled.
            </p>
          </div>
          <div className="legal-cookie-category preference">
            <div className="legal-cookie-category-header">
              <span className="legal-cookie-category-badge">Preference</span>
              <span>Can be cleared</span>
            </div>
            <p>
              These remember your choices such as your cookie consent decision, so you're not asked
              again on every visit.
            </p>
          </div>
          <div className="legal-cookie-category analytics">
            <div className="legal-cookie-category-header">
              <span className="legal-cookie-category-badge">Analytics</span>
              <span>Third-party</span>
            </div>
            <p>
              Firebase may set analytics cookies to help us understand how users interact with the
              Platform. This data is aggregated and anonymized.
            </p>
          </div>
        </div>
      </details>

      <details id="cookie-inventory">
        <summary>3. Cookie Inventory</summary>
        <p>Here is a complete list of the cookies and storage items used by PaperBull:</p>
        <div className="legal-table" tabIndex={0} role="region" aria-label="Scrollable table">
          <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Category</th>
              <th>Source</th>
              <th>Purpose</th>
              <th>Duration</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>session</code> (HTTP-only)</td>
              <td>Essential</td>
              <td>PaperBull</td>
              <td>Authenticates your session with the backend using Firebase ID token</td>
              <td>7 days or session end</td>
            </tr>
            <tr>
              <td>Firebase Auth Cookie</td>
              <td>Essential</td>
              <td>Firebase (Google)</td>
              <td>Maintains your Firebase Authentication state across page reloads</td>
              <td>Session / persistent</td>
            </tr>
            <tr>
              <td><code>_ga</code>, <code>_gid</code></td>
              <td>Analytics</td>
              <td>Google Analytics (via Firebase)</td>
              <td>Differentiates users and sessions for usage analytics</td>
              <td>2 years / 24 hours</td>
            </tr>
            <tr>
              <td>Razorpay Checkout</td>
              <td>Essential</td>
              <td>Razorpay</td>
              <td>Session state during payment checkout flow</td>
              <td>Session</td>
            </tr>
          </tbody>
          </table>
        </div>
      </details>

      <details id="local-storage">
        <summary>4. Local Storage Usage</summary>
        <p>
          In addition to cookies, PaperBull uses <code>localStorage</code> (browser-side storage that
          persists after closing the browser) for the following:
        </p>
        <div className="legal-table" tabIndex={0} role="region" aria-label="Scrollable table">
          <table>
          <thead>
            <tr>
              <th>Key</th>
              <th>Purpose</th>
              <th>Duration</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>paperbull_cookie_consent</code></td>
              <td>Records that you have acknowledged and accepted our cookie policy</td>
              <td>Persistent until manually cleared</td>
            </tr>
            <tr>
              <td>Firebase Auth Persistence</td>
              <td>
                Firebase stores authentication tokens in localStorage to keep you logged in across
                sessions (IndexedDB under <code>firebase:authUser:*</code>)
              </td>
              <td>Until logout or token expiry</td>
            </tr>
          </tbody>
          </table>
        </div>
        <div className="legal-note">
          <strong>Note:</strong> PaperBull requires cookies and localStorage to be enabled. If your
          browser has these disabled, you will see a warning asking you to re-enable them.
        </div>
      </details>

      <details id="third-party-cookies">
        <summary>5. Third-Party Cookies</summary>
        <p>
          Some cookies are placed by third-party services that we use. We do not control these cookies.
        </p>
        <ul>
          <li>
            <strong>Firebase / Google:</strong> Firebase Authentication sets cookies to maintain your
            login state.{" "}
            <a href="https://firebase.google.com/support/privacy" target="_blank" rel="noreferrer">
              Firebase Privacy Policy
            </a>
          </li>
          <li>
            <strong>Razorpay:</strong> The Razorpay Checkout SDK sets session cookies during payment
            flows.{" "}
            <a href="https://razorpay.com/privacy/" target="_blank" rel="noreferrer">
              Razorpay Privacy Policy
            </a>
          </li>
          <li>
            <strong>Google APIs:</strong> Google OAuth may set cookies for sign-in session management.{" "}
            <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">
              Google Privacy Policy
            </a>
          </li>
        </ul>
      </details>

      <details id="manage-cookies">
        <summary>6. Managing Your Preferences</summary>

        <h3>6.1 Withdraw Consent</h3>
        <p>
          You can withdraw your cookie consent at any time. Clicking the button below will clear your
          stored preference and show the cookie consent banner again on the next page load.
        </p>
        <button className="legal-action-btn" onClick={handleClearConsent}>
          Clear Cookie Consent &amp; Reset Preferences
        </button>
        {message && <p role="status">{message}</p>}

        <h3>6.2 Browser Settings</h3>
        <p>
          Most browsers allow you to control cookies through their settings. However, disabling
          essential cookies will break core PaperBull functionality including login and trading.
        </p>
        <p>Browser-specific cookie management guides:</p>
        <ul>
          <li>
            <a href="https://support.google.com/chrome/answer/95647" target="_blank" rel="noreferrer">
              Google Chrome
            </a>
          </li>
          <li>
            <a
              href="https://support.mozilla.org/en-US/kb/cookies-information-websites-store-on-your-computer"
              target="_blank"
              rel="noreferrer"
            >
              Mozilla Firefox
            </a>
          </li>
          <li>
            <a
              href="https://support.apple.com/guide/safari/manage-cookies-sfri11471/mac"
              target="_blank"
              rel="noreferrer"
            >
              Apple Safari
            </a>
          </li>
          <li>
            <a
              href="https://support.microsoft.com/en-us/microsoft-edge/delete-cookies-in-microsoft-edge-63947406-40ac-c3b8-57b9-2a946a29ae09"
              target="_blank"
              rel="noreferrer"
            >
              Microsoft Edge
            </a>
          </li>
        </ul>

        <h3>6.3 Do Not Track</h3>
        <p>
          PaperBull currently does not respond to "Do Not Track" (DNT) browser signals. We will update
          this policy when DNT compliance is implemented.
        </p>
      </details>

      <details id="cookie-contact">
        <summary>7. Contact</summary>
        <p>For questions about our use of cookies, please contact:</p>
        <div className="legal-contact-card">
          <div><strong>PaperBull India</strong></div>
          <div>Email: <a href="mailto:shashankjanagam04@gmail.com">shashankjanagam04@gmail.com</a></div>
          <div>Website: <a href="https://stockifyindia.app" target="_blank" rel="noreferrer">stockifyindia.app</a></div>
        </div>
      </details>
    </>
  );
}
