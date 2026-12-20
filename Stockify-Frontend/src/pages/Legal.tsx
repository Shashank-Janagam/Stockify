import { useLayoutEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import PrivacyPolicy from "./PrivacyPolicy";
import TermsAndConditions from "./TermsAndConditions";
import Disclaimer from "./Disclaimer";
import CookiePolicy from "./CookiePolicy";
import "../Styles/Legal.css";

const documents = [
  { id: "privacy", title: "Privacy Policy", Content: PrivacyPolicy },
  { id: "terms", title: "Terms & Conditions", Content: TermsAndConditions },
  { id: "cookie-policy", title: "Cookie Policy", Content: CookiePolicy },
  { id: "disclaimer", title: "Disclaimer", Content: Disclaimer },
] as const;

export function LegacyLegalLink({ section }: { section: typeof documents[number]["id"] }) {
  const { hash, search } = useLocation();
  // Both original documents used #changes.
  const target = section === "terms" && hash === "#changes" ? "#terms-changes" : hash;
  return <Navigate replace to={{ pathname: "/legal", search, hash: target || "#" + section }} />;
}

export default function Legal() {
  const { hash, key } = useLocation();
  const [active, setActive] = useState("privacy");
  const page = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const root = page.current!;
    const target = document.getElementById(hash.slice(1));
    if (target && root.contains(target)) {
      if (target instanceof HTMLDetailsElement) target.open = true;
      target.scrollIntoView({ behavior: "instant" });
    } else {
      window.scrollTo({ top: 0, behavior: "instant" });
    }

    const sections = Array.from(root.querySelectorAll("article"));
    const update = () => {
      const current = sections.filter(section => section.getBoundingClientRect().top <= 160).pop();
      setActive(current?.id || "privacy");
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    root.addEventListener("toggle", update, true);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      root.removeEventListener("toggle", update, true);
    };
  }, [hash, key]);

  return (
    <main className="pb-legal" ref={page}>
      <header>
        <h1>Legal</h1>
        <p>Last updated <time dateTime="2025-03-22">22 March 2025</time></p>
      </header>
      <div className="legal-layout">
        <nav aria-label="On this page">
          {documents.map(({ id, title }) => (
            <Link key={id} to={"#" + id} aria-current={active === id ? "location" : undefined}>
              {title}
            </Link>
          ))}
        </nav>
        <div className="legal-documents">
          {documents.map(({ id, title, Content }) => (
            <article key={id} id={id} aria-labelledby={id + "-title"}>
              <h2 id={id + "-title"}>{title}</h2>
              {id === "privacy" && <p className="legal-effective">Effective immediately</p>}
              <Content />
            </article>
          ))}
        </div>
      </div>
    </main>
  );
}
