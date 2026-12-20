import { Link, useLocation } from "react-router-dom";
import "../../Styles/PolicyPages.css";

const Footer = () => {
  const currentYear = new Date().getFullYear();
  const location = useLocation();

  if (location.pathname.startsWith("/aegis")) {
    return null;
  }

  return (
    <footer className="site-footer">
      <nav className="site-footer-links" aria-label="Legal links">
        <Link to="/legal#privacy">Privacy Policy</Link>
        <Link to="/legal#terms">Terms &amp; Conditions</Link>
        <Link to="/legal#cookie-policy">Cookie Policy</Link>
        <Link to="/legal#disclaimer">Disclaimer</Link>
      </nav>
      <p className="site-footer-copy">
        © {currentYear} PaperBull India. All rights reserved. &nbsp;|&nbsp; Paper trading for education only. Not SEBI registered.
      </p>
    </footer>
  );
};

export default Footer;
