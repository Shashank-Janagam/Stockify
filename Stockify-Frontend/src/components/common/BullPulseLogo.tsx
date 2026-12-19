import React, { useContext, useState } from "react";
import { AuthContext } from "../../auth/AuthProvider";

interface BullPulseLogoProps {
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}

export default function BullPulseLogo({ size = 44, className = "", style }: BullPulseLogoProps) {
  const { user } = useContext(AuthContext);
  const [imgError, setImgError] = useState(false);

  const photoURL = !imgError ? user?.photoURL : null;
  const initial = (user?.displayName?.[0] || user?.email?.[0] || "B").toUpperCase();

  return (
    <div
      className={className}
      style={{
        position: "relative",
        width: size,
        height: size,
        borderRadius: "50%",
        background: "linear-gradient(135deg, #051b3d 0%, #0b2e4f 55%, #059669 100%)",
        padding: 2,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        boxShadow: "0 4px 12px rgba(5, 150, 105, 0.18)",
        ...style,
      }}
      aria-label="BullPulse Portfolio Index"
    >
      {photoURL ? (
        <img
          src={photoURL}
          alt={user?.displayName || "BullPulse"}
          onError={() => setImgError(true)}
          style={{
            width: "100%",
            height: "100%",
            borderRadius: "50%",
            objectFit: "cover",
            background: "#ffffff",
          }}
        />
      ) : (
        <span
          style={{
            color: "#ffffff",
            fontWeight: 800,
            fontSize: Math.round(size * 0.42),
            lineHeight: 1,
          }}
        >
          {initial}
        </span>
      )}
      <span
        style={{
          position: "absolute",
          bottom: 0,
          right: 0,
          width: Math.max(10, Math.round(size * 0.26)),
          height: Math.max(10, Math.round(size * 0.26)),
          borderRadius: "50%",
          background: "#10b981",
          border: "2px solid #ffffff",
          boxShadow: "0 0 6px rgba(16, 185, 129, 0.7)",
        }}
      />
    </div>
  );
}
