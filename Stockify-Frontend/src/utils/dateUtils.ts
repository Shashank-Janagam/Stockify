
/**
 * Format timestamp for display in Indian Standard Time (IST)
 * @param timestamp - Timestamp string or Date object from backend
 * @returns Formatted date string in IST timezone (Asia/Kolkata)
 */
export function formatToIST(timestamp: string | Date | null | undefined): string {
  if (!timestamp) return "—";
  try {
    let date: Date;
    if (timestamp instanceof Date) {
      date = timestamp;
    } else if (typeof timestamp === "string") {
      const clean = timestamp.trim();
      // If it already has Z or timezone offset (+05:30, -04:00, etc.)
      if (clean.endsWith("Z") || /[+-]\d{2}(:\d{2})?$/.test(clean)) {
        date = new Date(clean);
      } else if (clean.includes("T") || clean.includes(" ")) {
        // String without explicit offset: if the backend stored it as UTC, parse as UTC so Asia/Kolkata renders +5:30 correctly
        const iso = clean.replace(" ", "T");
        date = new Date(iso + "Z");
        if (isNaN(date.getTime())) date = new Date(iso);
      } else {
        date = new Date(clean);
      }
    } else {
      date = new Date(timestamp);
    }

    if (isNaN(date.getTime())) return String(timestamp);

    return date.toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return String(timestamp);
  }
}

/**
 * Convert UTC timestamp to IST Date object
 * @param utcTimestamp - UTC timestamp string from backend
 * @returns Date object in IST
 */
export function toISTDate(utcTimestamp: string): Date {
  const date = new Date(utcTimestamp);
  // Add 5 hours 30 minutes to UTC to get IST
  const istOffset = 5.5 * 60 * 60 * 1000; // 5.5 hours in milliseconds
  return new Date(date.getTime() + istOffset);
}

/**
 * Check if Indian stock market is currently open
 * @returns boolean indicating if market is live
 */
export function isMarketLive(): boolean {
  const now = new Date();
  const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
  const ist = new Date(utc + (3600000 * 5.5));
  const day = ist.getDay(); 
  if (day === 0 || day === 6) return false;
  
  const timeInMinutes = ist.getHours() * 60 + ist.getMinutes();
  const startMinutes = 9 * 60 + 15; // 09:15 AM
  const endMinutes = 15 * 60 + 30;  // 03:30 PM
  
  return timeInMinutes >= startMinutes && timeInMinutes <= endMinutes;
}
