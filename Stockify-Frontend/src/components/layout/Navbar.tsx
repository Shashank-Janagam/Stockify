// @ts-nocheck
import { NavLink, useNavigate, useLocation } from "react-router-dom";
import "../../Styles/Navbar.css";
import logo from "../../assets/logos/paperbull.png";
import { AuthContext } from "../../auth/AuthProvider";
import { useContext, useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { ClipboardList, Headset, Moon, Phone, Sun, Search, KeyRound, LogOut, Settings, Wallet } from "lucide-react";

import { useAssistantCall } from "../aegis/AssistantCallProvider";
import { useTheme } from "../../context/ThemeContext";
import SearchOverlay from "./SearchOverlay";
import { ArrowLeft, ChartNoAxesCombined, Layers, Menu, Newspaper, PieChart, Sparkles, X } from "lucide-react";

const mobileDestinations = [
  { path: "/dashboard", label: "Markets", icon: ChartNoAxesCombined },
  { path: "/portfolio", label: "Portfolio", icon: PieChart },
  { path: "/aegis", label: "AEGIS", icon: Sparkles },
  { path: "/news", label: "News", icon: Newspaper },
  { path: "/algo-backtest/studio", label: "Studio", icon: Layers },
];

interface NavbarProps {
  onLoginClick: () => void;
}


const NavBar = ({ onLoginClick }: NavbarProps) => {
  const assistantCall = useAssistantCall();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, loading, logout, isGoogleOnlyUser } = useContext(AuthContext);

  const isAegis = location.pathname.startsWith("/aegis");
  const isStock = location.pathname.startsWith("/stocks/");
  const showDock = user && !isStock && !isAegis && !location.pathname.startsWith("/algo-backtest");
  const { theme, toggle } = useTheme();
  const themeLabel = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";

  const [openSearch, setOpenSearch] = useState(false);
  const [openProfile, setOpenProfile] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => { setMenuOpen(false); }, [location, openSearch, openProfile]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [menuOpen]);

  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const getProfilePhoto = (user: User | null): string | null => {
  if (!user) return null;
  if (user.photoURL) return user.photoURL;

  const googleProvider = user.providerData.find(
    (p) => p.providerId === "google.com"
  );
  
  return googleProvider?.photoURL ?? null;
};
  const profilePhoto = getProfilePhoto(user);
  /* ---------- RESET IMAGE STATE WHEN USER CHANGES ---------- */


  /* ---------- CLOSE PROFILE ON OUTSIDE CLICK ---------- */
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node)
      ) {
        setOpenProfile(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () =>
      document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  /* ---------- RENDER ---------- */
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        if (user) {
          setOpenSearch(true);
        }
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [user]);

  /* ---------- LOGOUT ---------- */
  const handleLogout = async () => {
    try {
      await logout();
      setOpenProfile(false);
      navigate("/", { replace: true });
    } catch (err) {
      console.log("Logout error:", err);
    }
  };
  
  const shouldAutoHide = isAegis;

  return (
    <>
      {shouldAutoHide && <div className="aegis-navbar-trigger"></div>}
      <nav className={`groww-navbar ${shouldAutoHide ? "aegis-auto-hide" : ""}`}><div className="nav-inner">
        {/* ---------------- LEFT ---------------- */}
        <div className="nav-left">
          {isStock && <button type="button" className="pb-stock-back" aria-label="Back"
            onClick={() => window.history.state?.idx > 0 ? navigate(-1) : navigate(user ? "/dashboard" : "/")}>
            <ArrowLeft size={22} />
          </button>}
          {user && <button className="pb-mobile-menu" aria-label={menuOpen ? "Close navigation" : "Open navigation"}
            aria-expanded={menuOpen} aria-controls="pb-navigation" onClick={() => setMenuOpen(!menuOpen)}>
            {menuOpen ? <X size={21}/> : <Menu size={21}/>}
          </button>}
          <div
            className="logo"
            onClick={() => navigate("/dashboard")}
            style={{ cursor: "pointer" }}
          >
            <img src={logo} alt="Logo" className="logo-icon" />
            <div className="logo-text-wrapper">
              <span className="logo-text" style={{ color: "var(--pb-ink, #051b3d)", fontWeight: "bold" }}>APER</span>
              <span className="logo-text" style={{ color: "var(--pb-positive, #0ea659)", fontWeight: "bold" }}>BULL</span>
            </div>
          </div>

          {menuOpen && <button className="pb-nav-shade" aria-label="Dismiss navigation" onClick={() => setMenuOpen(false)} />}
          <div id="pb-navigation" className={menuOpen ? "main-tabs mobile-open" : "main-tabs"} onClick={() => setMenuOpen(false)}>
            {user && (
              <>
                <NavLink to="/" className="tab1" end>
                  Home
                </NavLink>
                <NavLink to="/dashboard" className="tab1">
                  Dashboard
                </NavLink>
                <NavLink to="/portfolio" className="tab1">
                  Portfolio
                </NavLink>

                <NavLink to="/user/balance" className="tab1">
                  Funds
                </NavLink>
                <NavLink to="/news" className="tab1">
                  News
                </NavLink>
                <NavLink to="/aegis" className="tab1">
                  ✨ AEGIS
                </NavLink>
                <NavLink to="/algo-backtest/studio" className="tab1">
                   Studio
                </NavLink>
              </>
            )}
          </div>
        </div>

        {/* ---------------- RIGHT ---------------- */}
        <div className="nav-right">
          {/* SEARCH */}
          {user && (
            <button type="button" aria-label="Search stocks"
              className="search-box"
              onClick={() => setOpenSearch(true)}
            >
              <Search size={17} aria-hidden="true" />
              <span className="search-placeholder">Search Stocks...</span>
              <span className="shortcut">Ctrl + K</span>
            </button>
          )}

          {user && (
            <button
              type="button"
              className="assistant-launch"
              title="Call assistant"
              aria-label="Call assistant"
              aria-pressed={assistantCall.active}
              onClick={() => {
                setMenuOpen(false);
                if (assistantCall.active) assistantCall.close();
                else assistantCall.open();
              }}
            >
              <Phone size={14} aria-hidden="true" />
              <span className="assistant-launch-label">Call assistant</span>
            </button>
          )}
          <button type="button" className="pb-theme-toggle" title={themeLabel} aria-label={themeLabel} onClick={toggle}>
            {theme === "dark" ? <Sun size={19} /> : <Moon size={19} />}
          </button>

          <div className="profile-dropdown-container" ref={dropdownRef}
            onKeyDown={event => {
              if (event.key === "Escape" && openProfile) {
                setOpenProfile(false);
                dropdownRef.current?.querySelector("button")?.focus();
              }
            }}
            onBlur={event => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpenProfile(false);
            }}
          >
            {loading ? (
              // ⏳ Only profile placeholder
              <div className="profile-btn">
                <div className="profile-fallback">…</div>
              </div>
            ) : user ? (
              <>
                <button
                  className="profile-btn"
                  aria-label="Your account"
                  aria-expanded={openProfile}
                  aria-controls={openProfile ? "account-dropdown" : undefined}
                  onClick={() => setOpenProfile((p) => !p)}
                >
                  {profilePhoto ? (
                    <img
                      src={profilePhoto}
                      alt="profile"
                      className="profile-img"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <div className="profile-fallback">
                      {(user.displayName?.[0] ?? "U").toUpperCase()}
                    </div>
                  )}
                </button>

                {openProfile && (
                  <div id="account-dropdown" className="profile-dropdown">
                    <div className="profile-dropdown-header">
                      <div className="profile-dropdown-name">
                        {user.displayName ?? "User"}
                      </div>
                      <div className="profile-dropdown-email">
                        {user.email ?? ""}
                      </div>
                    </div>

                    <div className="profile-dropdown-menu">
                      {[
                        { label: "All orders", path: "/dashboard", icon: ClipboardList, state: { tab: "Orders" } },
                        { label: "Settings", path: "/settings", icon: Settings },
                        { label: "Wallet", path: "/user/balance", icon: Wallet },
                        { label: "24/7 customer support", path: "/support", icon: Headset },
                        ...(isGoogleOnlyUser ? [{ label: "Set password", path: "/set-password", icon: KeyRound }] : []),
                      ].map(({ label, path, icon: Icon, state }) => (
                        <button
                          key={path}
                          className="profile-item"
                          onClick={() => {
                            navigate(path, { state });
                            setOpenProfile(false);
                          }}
                        >
                          <Icon aria-hidden="true" />
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="profile-dropdown-footer">
                      <button className="profile-item profile-dropdown-logout" onClick={handleLogout}>
                        <LogOut aria-hidden="true" />
                        Log out
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <button className="login-btn" onClick={onLoginClick}>
                Login
              </button>
            )}
          </div>
        </div>
      </div></nav>
      {showDock && <nav className="pb-app-dock" aria-label="Quick navigation">
        {mobileDestinations.map(({path, label, icon: Icon}) => (
          <NavLink key={path} to={path} onClick={() => window.scrollTo(0, 0)}>
            <Icon size={21} aria-hidden="true" /><span>{label}</span>
          </NavLink>
        ))}
      </nav>}

      {/* SEARCH OVERLAY */}
      <SearchOverlay
        isOpen={openSearch}
        onClose={() => setOpenSearch(false)}
      />
    </>
  );
};

export default NavBar;
