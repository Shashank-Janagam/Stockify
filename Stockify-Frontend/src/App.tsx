import { BrowserRouter, Routes, Route, useLocation } from "react-router-dom";
import { useState, useEffect, useContext } from "react";
import NavBar from "./components/layout/Navbar.tsx";
import LoginModal from "./components/auth/LoginModule.tsx";
import CookieConsent from "./components/layout/CookieConsent.tsx";
import Footer from "./components/layout/Footer.tsx";
import HomePage from "./pages/HomePage.tsx";
import "./App.css";
import ProtectedRoute from "./auth/ProtectedRoute.tsx";
import Dashboard from "./pages/Dashboard.tsx";
import Settings from "./pages/Settings.tsx";
import StockPageSSE from "./pages/StokesPageSSE.tsx";
import FundsPage from "./pages/FundsPage.tsx";
import PaperBullStudio from "./pages/PaperBullStudio.tsx";
import { ExploreSSEProvider } from "./context/ExploreSSEContext";
import { WebSocketProvider } from "./context/WebSocketContext";
import Portfolio from "./pages/Portfolio.tsx";
import PortfolioPnLPage from "./pages/PortfolioPnLPage.tsx";
import SetPassword from "./components/auth/SetPassword.tsx";
import PrivacyPolicy from "./pages/PrivacyPolicy.tsx";
import TermsAndConditions from "./pages/TermsAndConditions.tsx";
import CookiePolicy from "./pages/CookiePolicy.tsx";
import Disclaimer from "./pages/Disclaimer.tsx";
import CustomerSupport from "./pages/CustomerSupport.tsx";
import NewsPage from "./pages/NewsPage.tsx";
import AegisPage from "./pages/AegisPage.tsx";
import MarketMoversPage from "./pages/MarketMoversPage.tsx";
import AlertsPage from "./pages/AlertsPage.tsx";
import { PortfolioThemeProvider } from "./context/PortfolioThemeContext";

import { AuthContext } from "./auth/AuthProvider.tsx";
import GlobalOrderNotification from "./components/common/GlobalOrderNotification.tsx";

/* ---------------- TITLE MANAGER ---------------- */

const RouteTitleManager = () => {
  const location = useLocation();

  useEffect(() => {
    if (location.pathname.startsWith("/stocks/")) {
      document.title = "PaperBull | Stock Details";
      return;
    }

    const routeTitles: Record<string, string> = {
      "/": "PaperBull | Home",
      "/dashboard": "PaperBull | Dashboard",
      "/user/balance": "PaperBull | Funds",
      "/news": "PaperBull | News & Announcements",
      "/privacy-policy": "PaperBull | Privacy Policy",
      "/terms": "PaperBull | Terms & Conditions",
      "/cookie-policy": "PaperBull | Cookie Policy",
      "/algo-backtest": "PaperBull | Algo Backtest",
      "/algo-backtest/studio": "PaperBull | Strategy Studio",
      "/aegis": "PaperBull | AEGIS — AI Insights",
      "/portfolio/pnl": "PaperBull | My Portfolio P&L",
      "/live-trading": "PaperBull | Live Trading Room",
      "/alerts": "PaperBull | Active Alerts",
      "/support": "PaperBull | Customer Support",
    };

    document.title = routeTitles[location.pathname] ?? "PaperBull";
  }, [location.pathname]);

  return null;
};

/* ---------------- APP ---------------- */

const App = () => {
  const [showLogin, setShowLogin] = useState(false);
  const { user } = useContext(AuthContext);

  useEffect(() => {
    if (user) {
      setShowLogin(false);
    }
  }, [user]);

  // Load Razorpay once
  useEffect(() => {
    if (document.getElementById("razorpay-sdk")) return;

    const script = document.createElement("script");
    script.id = "razorpay-sdk";
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;

    document.body.appendChild(script);
  }, []);

  return (
    <PortfolioThemeProvider>
      <BrowserRouter>
        <WebSocketProvider>
          <ExploreSSEProvider> {/* 🔥 PERSISTENT SSE */}
            <RouteTitleManager />

            <CookieConsent />

            <NavBar onLoginClick={() => setShowLogin(true)} />

            {/* Global Order Execution Notification */}
            <GlobalOrderNotification />

            {showLogin && (
              <LoginModal onClose={() => setShowLogin(false)} />
            )}

            <div className="page-content">
              <Routes>
                <Route
                  path="/"
                  element={<HomePage onLoginClick={() => setShowLogin(true)} />}
                />

                <Route
                  path="/stocks/:symbol"
                  element={<StockPageSSE onLoginClick={() => setShowLogin(true)} />}
                />

                <Route
                  path="/stocks/:symbol/:name"
                  element={<StockPageSSE onLoginClick={() => setShowLogin(true)} />}
                />

                <Route
                  path="/user/balance"
                  element={
                    <ProtectedRoute>
                      <FundsPage />
                    </ProtectedRoute>
                  }
                />

                <Route
                  path="/portfolio"
                  element={
                    <ProtectedRoute>
                      <Portfolio />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/portfolio/pnl"
                  element={
                    <ProtectedRoute>
                      <PortfolioPnLPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/set-password"
                  element={
                    <ProtectedRoute>
                      <SetPassword />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/dashboard"
                  element={
                    <ProtectedRoute>
                      <Dashboard />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/settings"
                  element={
                    <ProtectedRoute>
                      <Settings />
                    </ProtectedRoute>
                  }
                />
                
                <Route
                  path="/algo-backtest"
                  element={
                    <ProtectedRoute>
                      <PaperBullStudio />
                    </ProtectedRoute>
                  }
                />

                <Route
                  path="/algo-backtest/studio"
                  element={
                    <ProtectedRoute>
                      <PaperBullStudio />
                    </ProtectedRoute>
                  }
                />

                
                {/* ---- Policy Pages ---- */}
                <Route path="/privacy-policy" element={<PrivacyPolicy />} />
                <Route path="/terms" element={<TermsAndConditions />} />
                <Route path="/cookie-policy" element={<CookiePolicy />} />
                <Route path="/disclaimer" element={<Disclaimer />} />
                <Route path="/support" element={<CustomerSupport />} />
                <Route path="/news" element={<NewsPage />} />

                <Route
                  path="/aegis"
                  element={
                    <ProtectedRoute>
                      <AegisPage />
                    </ProtectedRoute>
                  }
                />

                <Route
                  path="/market-movers"
                  element={
                    <ProtectedRoute>
                      <MarketMoversPage onLoginClick={() => setShowLogin(true)} />
                    </ProtectedRoute>
                  }
                />

                <Route
                  path="/alerts"
                  element={
                    <ProtectedRoute>
                      <AlertsPage />
                    </ProtectedRoute>
                  }
                />

              </Routes>
            </div>
            <Footer />
          </ExploreSSEProvider>
        </WebSocketProvider>
      </BrowserRouter>
    </PortfolioThemeProvider>
  );
};

export default App;
