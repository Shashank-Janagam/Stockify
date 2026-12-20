import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Sun, Moon } from "lucide-react";
import { useTheme } from "../context/ThemeContext";
import aegisLogo from "../assets/logos/aegis.png";
import "../Styles/SharedAegisChat.css";

type SharedChat = { title: string; messages: { role: "user" | "ai"; content: string }[] };

// Keep shared text inert. Only render headings and emphasis as React elements.
function Reply({ text }: { text: string }) {
  return text.split("\n").map((line, index) => {
    const heading = /^#{1,6}\s+/.test(line);
    const Tag = heading ? "h3" : "p";
    return <Tag key={index}>{line.replace(/^#{1,6}\s+/, "").split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
      i % 2 ? <strong key={i}>{part.slice(2,-2)}</strong> : part
    )}</Tag>;
  });
}

export default function SharedAegisChat() {
  const { token } = useParams();
  const { theme, toggle } = useTheme();
  const [chat, setChat] = useState<SharedChat>();
  const [error, setError] = useState("");

  useEffect(() => {
    setChat(undefined);
    setError("");
    const controller = new AbortController();
    fetch((import.meta.env.VITE_HOST_ADDRESS || "") + "/api/ai/aegis/shared/" + encodeURIComponent(token || ""), {
      signal: controller.signal, credentials: "omit", cache: "no-store",
    }).then(async response => {
      if (!response.ok) throw new Error("This shared chat is unavailable.");
      return response.json();
    }).then(data => { if (!controller.signal.aborted) setChat(data); })
      .catch(() => { if (!controller.signal.aborted) setError("This shared chat is unavailable."); });
    return () => controller.abort();
  }, [token]);

  useEffect(() => {
    document.title = chat ? chat.title + " | AEGIS" : "Shared AEGIS chat";
  }, [chat]);

  return <main className="aegis-shared">
    <header>
      <Link to="/"><img src={aegisLogo} alt="" />AEGIS</Link>
      <span>Shared conversation</span>
      <button className="pb-theme-toggle" aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"} onClick={toggle}>
        {theme === "dark" ? <Sun size={19} /> : <Moon size={19} />}
      </button>
    </header>
    {error ? <div className="aegis-shared-state" role="alert">{error}</div> :
      !chat ? <div className="aegis-shared-state" role="status">Loading conversation…</div> :
      <article>
        <h1>{chat.title}</h1>
        {chat.messages.map((message, index) => <section key={index} className={message.role === "user" ? "user" : "assistant"}>
          {message.role === "ai" && <h2>AEGIS</h2>}
          {message.role === "user" ? <p>{message.content}</p> : <Reply text={message.content} />}
        </section>)}
      </article>}
    <footer>Read only · AEGIS provides educational insights, not financial advice.</footer>
  </main>;
}
