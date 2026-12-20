// @ts-nocheck
import { NavLink, useNavigate, useLocation } from "react-router-dom";
import "../../Styles/Navbar.css";
const logo = "https://mystockifyassets.blob.core.windows.net/assets/logos/paperbull.png";
import { AuthContext } from "../../auth/AuthProvider";
import { useContext, useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { ClipboardList, Headset, Moon, Sun, Search, KeyRound, LogOut, Settings, Wallet } from "lucide-react";

import { useTheme } from "../../context/ThemeContext";
import SearchOverlay from "./SearchOverlay";

interface NavbarProps {
  onLoginClick: () => void;
}


const NavBar = ({ onLoginClick }: NavbarProps) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, loading, logout, isGoogleOnlyUser } = useContext(AuthContext);

  const isAegis = location.pathname.startsWith("/aegis");
  const { theme, toggle } = useTheme();
  const themeLabel = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";

  const [openSearch, setOpenSearch] = useState(false);
  const [openProfile, setOpenProfile] = useState(false);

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

          <div className="main-tabs">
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

      {/* SEARCH OVERLAY */}
      <SearchOverlay
        isOpen={openSearch}
        onClose={() => setOpenSearch(false)}
      />
    </>
  );
};

export default NavBar;
