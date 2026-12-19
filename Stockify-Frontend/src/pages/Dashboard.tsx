import { useState, useEffect, useLayoutEffect, useRef, lazy, Suspense } from "react";
import Explore from "../components/explore/Explore";
import "../Styles/dashboard.css";
import HoldingsPage from "../components/portfolio/HoldingsPage.tsx";
import PositionsPage from "../components/portfolio/PositionsPage.tsx";
import HeaderIndices from "../components/layout/HeaderIndices.tsx";
import { useLocation } from "react-router-dom";

// Lazy load the OrderHistory component
const OrderHistory = lazy(() => import("../components/portfolio/OrderHistory.tsx"));

const TABS = ["Explore", "Holdings", "Positions", "Orders"];

export default function Dashboard() {
  const location = useLocation();
  const [tab, setTab] = useState<string>(() => {
    // Priority: 1. Navigation State, 2. Session Storage, 3. Default
    return location.state?.tab || sessionStorage.getItem("CurrentDashboard") || "Explore";
  });

  const tabRefs = useRef<Record<string, HTMLSpanElement | null>>({});
  const [indicator, setIndicator] = useState<{ left: number; width: number }>({ left: 0, width: 0 });

  const updateIndicator = () => {
    const el = tabRefs.current[tab];
    if (el) {
      setIndicator({ left: el.offsetLeft, width: el.offsetWidth });
    }
  };

  useLayoutEffect(() => {
    updateIndicator();
  }, [tab]);

  useEffect(() => {
    window.addEventListener("resize", updateIndicator);
    return () => window.removeEventListener("resize", updateIndicator);
  }, [tab]);

  // Update tab if location state changes (e.g. navigation from Navbar)
  useEffect(() => {
    if (location.state?.tab) {
      setTab(location.state.tab);
    }
  }, [location.state]);

  useEffect(() => {
    sessionStorage.setItem("CurrentDashboard", tab);
  }, [tab]);

  return (
    <div className="app">
      <header className="top-nav">
        <div className="top-nav-inner">
          <div className="dashboard-tabs-container">
            {TABS.map(t => (
              <span
                key={t}
                ref={(el) => { tabRefs.current[t] = el; }}
                className={tab === t ? "dashboard-tab active" : "dashboard-tab"}
                onClick={() => setTab(t)}
              >
                {t}
              </span>
            ))}
            <span
              className="dashboard-tab-indicator"
              style={{
                transform: `translateX(${indicator.left}px)`,
                width: `${indicator.width}px`,
              }}
            />
          </div>
        </div>
      </header>

      <HeaderIndices />

      <div className="app2">

      {tab === "Explore" && <Explore />}
      {tab === "Holdings" && <HoldingsPage />}
      {tab === "Positions" && <PositionsPage />}
      {tab === "Orders" && (
        <Suspense fallback={<div className="loading-shimmer-block">Loading...</div>}>
          <OrderHistory />
        </Suspense>
      )}


    </div>
    </div>
  );
}
