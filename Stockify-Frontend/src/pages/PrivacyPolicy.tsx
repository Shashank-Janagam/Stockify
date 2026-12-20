import { Link } from "react-router-dom";

export default function PrivacyPolicy() {
  return (
    <>
      <div className="legal-intro">
        <p>
          Welcome to <strong>PaperBull</strong> ("we", "our", or "us"). Your privacy matters to us. This
          Privacy Policy explains how we collect, use, store, and protect your personal information when
          you use our paper trading platform at{" "}
          <a href="https://stockifyindia.app" target="_blank" rel="noreferrer">
            stockifyindia.app
          </a>
          .
        </p>
        <p>
          By accessing or using PaperBull, you agree to the collection and use of information in
          accordance with this policy.
        </p>
      </div>

      <details id="information-we-collect" open>
        <summary>1. Information We Collect</summary>

        <h3>1.1 Information You Provide</h3>
        <ul>
          <li><strong>Account Details:</strong> Email address, display name, and profile picture when you sign up via Google OAuth or email/password.</li>
          <li><strong>Password:</strong> If you choose to set a password (in addition to Google login), it is securely hashed via Firebase Authentication.</li>
          <li><strong>Payment Information:</strong> When you add virtual funds using Razorpay, we receive payment confirmation data including order IDs and transaction references. We do not store your raw card or bank account details — these are handled solely by Razorpay.</li>
        </ul>

        <h3>1.2 Information Collected Automatically</h3>
        <ul>
          <li><strong>Usage Data:</strong> Pages visited, features used, stock searches, order history, and session duration.</li>
          <li><strong>Device &amp; Browser Data:</strong> IP address, browser type, operating system, and device identifiers for security and analytics purposes.</li>
          <li><strong>Authentication Tokens:</strong> Firebase ID tokens are exchanged with our backend via secure HTTP-only cookies to maintain your session.</li>
          <li><strong>WebSocket Activity:</strong> Real-time stock price subscription requests you make during your session.</li>
          <li><strong>Cookie Consent:</strong> We store your cookie acceptance preference in <code>localStorage</code> under the key <code>paperbull_cookie_consent</code>.</li>
        </ul>

        <h3>1.3 Information from Third Parties</h3>
        <ul>
          <li><strong>Google OAuth:</strong> When you sign in with Google, we receive your name, email, and profile picture as provided by Google.</li>
          <li><strong>Razorpay:</strong> Payment success/failure webhooks are received from Razorpay to update your virtual wallet balance.</li>
          <li><strong>Market Data Providers:</strong> We fetch real-time and historical stock data from market data APIs (NSE/BSE indices). This data is not tied to your personal identity.</li>
        </ul>
      </details>

      <details id="how-we-use">
        <summary>2. How We Use Your Information</summary>
        <p>We use the information we collect for the following purposes:</p>
        <div className="legal-table" tabIndex={0} role="region" aria-label="Scrollable table">
          <table>
          <thead>
            <tr>
              <th>Purpose</th>
              <th>Legal Basis</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Authenticating your identity and maintaining secure sessions</td>
              <td>Contractual necessity</td>
            </tr>
            <tr>
              <td>Processing virtual fund deposits and displaying wallet balance</td>
              <td>Contractual necessity</td>
            </tr>
            <tr>
              <td>Executing paper buy/sell orders and maintaining portfolio records</td>
              <td>Contractual necessity</td>
            </tr>
            <tr>
              <td>Delivering real-time stock data via WebSocket / SSE streams</td>
              <td>Contractual necessity</td>
            </tr>
            <tr>
              <td>Providing AI-generated stock insights and analysis</td>
              <td>Legitimate interest</td>
            </tr>
            <tr>
              <td>Improving platform performance and preventing abuse</td>
              <td>Legitimate interest</td>
            </tr>
            <tr>
              <td>Sending password reset emails (on your request)</td>
              <td>Consent</td>
            </tr>
            <tr>
              <td>Analyzing aggregate usage patterns (non-personal)</td>
              <td>Legitimate interest</td>
            </tr>
          </tbody>
          </table>
        </div>
        <p>
          We do <strong>not</strong> sell, rent, or trade your personal data to any third party for
          marketing purposes.
        </p>
      </details>

      <details id="data-storage">
        <summary>3. Data Storage &amp; Security</summary>
        <ul>
          <li>
            <strong>Database:</strong> Your account information, virtual portfolio, order history,
            and wallet balance are stored in a MongoDB database hosted on secure cloud infrastructure.
          </li>
          <li>
            <strong>Authentication:</strong> Managed by <strong>Firebase Authentication</strong> (Google's
            cloud platform), which uses industry-standard encryption and security practices.
          </li>
          <li>
            <strong>Session Tokens:</strong> Authentication tokens are stored in HTTP-only cookies with
            appropriate <code>SameSite</code> and <code>Secure</code> flags to prevent XSS attacks.
          </li>
          <li>
            <strong>HTTPS:</strong> All data transmission between your browser and our servers is
            encrypted using TLS/SSL.
          </li>
          <li>
            <strong>Rate Limiting:</strong> Our API enforces rate limits (10 AI requests per minute
            per IP) to prevent abuse.
          </li>
          <li>
            <strong>Payment Security:</strong> Razorpay webhook signatures are cryptographically
            verified before processing any payment events.
          </li>
        </ul>
        <div className="legal-note">
          <strong>Important:</strong> While we implement strong security measures, no system is 100%
          secure. We encourage you to use a strong, unique password and enable Google Sign-In for
          added security.
        </div>
      </details>

      <details id="third-party">
        <summary>4. Third-Party Services</summary>
        <p>PaperBull integrates with the following third-party services, each with their own privacy policies:</p>
        <div className="legal-third-party-grid">
          <div className="legal-third-party-card">
            <div className="legal-third-party-name">Firebase (Google)</div>
            <div className="legal-third-party-role">Authentication, Google Sign-In</div>
            <a href="https://firebase.google.com/support/privacy" target="_blank" rel="noreferrer">Privacy Policy →</a>
          </div>
          <div className="legal-third-party-card">
            <div className="legal-third-party-name">Razorpay</div>
            <div className="legal-third-party-role">Payment processing for virtual funds</div>
            <a href="https://razorpay.com/privacy/" target="_blank" rel="noreferrer">Privacy Policy →</a>
          </div>
          <div className="legal-third-party-card">
            <div className="legal-third-party-name">Google APIs</div>
            <div className="legal-third-party-role">OAuth 2.0 login, profile data</div>
            <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Privacy Policy →</a>
          </div>
          <div className="legal-third-party-card">
            <div className="legal-third-party-name">Gemini AI (Google)</div>
            <div className="legal-third-party-role">AI-powered stock insights</div>
            <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Privacy Policy →</a>
          </div>
        </div>
        <p>
          We encourage you to review the privacy policies of these services. We are not responsible
          for the privacy practices of third-party services.
        </p>
      </details>

      <details id="cookies">
        <summary>5. Cookies &amp; Local Storage</summary>
        <p>We use cookies and browser local storage to operate the platform. See our <Link to="/legal#cookie-policy">Cookie Policy</Link> for full details.</p>
        <div className="legal-table" tabIndex={0} role="region" aria-label="Scrollable table">
          <table>
          <thead>
            <tr>
              <th>Name / Key</th>
              <th>Type</th>
              <th>Purpose</th>
              <th>Duration</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Session Cookie (HTTP-only)</td>
              <td>Essential</td>
              <td>Maintains your authenticated session</td>
              <td>Session / 7 days</td>
            </tr>
            <tr>
              <td><code>paperbull_cookie_consent</code></td>
              <td>Preference</td>
              <td>Stores your cookie consent decision</td>
              <td>Persistent (localStorage)</td>
            </tr>
            <tr>
              <td>Firebase Auth State</td>
              <td>Essential</td>
              <td>Maintains Firebase authentication state</td>
              <td>Session</td>
            </tr>
          </tbody>
          </table>
        </div>
      </details>

      <details id="user-rights">
        <summary>6. Your Rights</summary>
        <p>Depending on your jurisdiction (including under GDPR and Indian IT Act), you have the following rights:</p>
        <ul>
          <li><strong>Right to Access:</strong> Request a copy of the personal data we hold about you.</li>
          <li><strong>Right to Correction:</strong> Update or correct inaccurate personal information.</li>
          <li><strong>Right to Deletion:</strong> Request deletion of your account and associated data.</li>
          <li><strong>Right to Withdraw Consent:</strong> Withdraw consent for optional data processing at any time.</li>
          <li><strong>Right to Data Portability:</strong> Request your data in a machine-readable format.</li>
          <li><strong>Right to Object:</strong> Object to processing based on legitimate interest.</li>
        </ul>
        <p>
          To exercise any of these rights, please contact us at{" "}
          <a href="mailto:shashankjanagam04@gmail.com">shashankjanagam04@gmail.com</a>. We will respond
          within 30 days.
        </p>
      </details>

      <details id="data-retention">
        <summary>7. Data Retention</summary>
        <ul>
          <li><strong>Account Data:</strong> Retained for as long as your account is active.</li>
          <li><strong>Order History &amp; Portfolio:</strong> Retained for the lifetime of your account for your reference.</li>
          <li><strong>Transaction Records:</strong> Payment records are retained for up to <strong>7 years</strong> as required by applicable financial regulations.</li>
          <li><strong>After Account Deletion:</strong> Personal data is deleted within 30 days. Anonymized aggregate data may be retained indefinitely for analytics.</li>
        </ul>
      </details>

      <details id="childrens-privacy">
        <summary>8. Children's Privacy</summary>
        <p>
          PaperBull is not directed at children under the age of <strong>18</strong>. We do not knowingly
          collect personal information from minors. If you believe a child has provided us with personal
          information, please contact us immediately and we will delete that information.
        </p>
      </details>

      <details id="changes">
        <summary>9. Changes to This Policy</summary>
        <p>
          We may update this Privacy Policy from time to time. We will notify you of significant changes
          by updating the "Last updated" date at the top of this page. Your continued use of PaperBull
          after changes are posted constitutes your acceptance of the updated policy.
        </p>
      </details>

      <details id="contact">
        <summary>10. Contact Us</summary>
        <p>If you have any questions about this Privacy Policy, please reach out to us:</p>
        <div className="legal-contact-card">
          <div><strong>PaperBull India</strong></div>
          <div>Email: <a href="mailto:shashankjanagam04@gmail.com">shashankjanagam04@gmail.com</a></div>
          <div>Website: <a href="https://stockifyindia.app" target="_blank" rel="noreferrer">stockifyindia.app</a></div>
        </div>
      </details>
    </>
  );
}
