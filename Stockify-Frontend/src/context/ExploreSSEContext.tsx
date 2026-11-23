import { createContext, useContext, useEffect, useState } from "react";
import { AuthContext } from "../auth/AuthProvider";
import { useWebSocket } from "./WebSocketContext";

type ExploreContextType = {
  data: any;
  followedData: any[];
  invested: any[];
  holdingsSummary: any | null;
  indicesData: any;
  ready: boolean;
};

const ExploreSSEContext = createContext<ExploreContextType | null>(null);

export function ExploreSSEProvider({ children }: { children: React.ReactNode }) {
  const { user } = useContext(AuthContext);

  const [data, setData] = useState<any>(null);
  const [followedData, setFollowedData] = useState<any[]>([]);
  const [invested, setInvested] = useState<any[]>([]);
  const [holdingsSummary, setHoldingsSummary] = useState<any | null>(null);
  const [indicesData, setIndicesData] = useState<any>(null);
  const [ready, setReady] = useState(false);
  
  const { subscribe, unsubscribe, lastMessage } = useWebSocket();
  


  useEffect(() => {
    if (!user) {
      setReady(false);
      setData(null);
      setFollowedData([]);
      setInvested([]);
      setHoldingsSummary(null);
      setIndicesData([]);
      return;
    }

    subscribe("EXPLORE_LIVE");
    subscribe("INDICES_LIVE");
    subscribe("FOLLOWED_LIVE");
    subscribe("HOLDINGS_LIVE");

    return () => {
      unsubscribe("EXPLORE_LIVE");
      unsubscribe("INDICES_LIVE");
      unsubscribe("FOLLOWED_LIVE");
      unsubscribe("HOLDINGS_LIVE");
    };
  }, [user]);

  useEffect(() => {
    if (!lastMessage) return;

    if (lastMessage.type === "INDICES_UPDATE") {
      setIndicesData(lastMessage.data ?? []);
    }

    if (lastMessage.type === "EXPLORE_UPDATE") {
      setData(lastMessage.data);
      setReady(true);
      
      const marketState = lastMessage.data?.mostTraded?.[0]?.marketState;
      if (marketState && marketState !== "REGULAR") {
        console.log("🛑 Market closed — explore update received");
      }
    }

    if (lastMessage.type === "FOLLOWED_UPDATE") {
      setFollowedData(lastMessage.data.followedData ?? []);
      setInvested(lastMessage.data.invested ?? []);
    }

    if (lastMessage.type === "HOLDINGS_UPDATE") {
      setHoldingsSummary(lastMessage.data.summary ?? null);
    }
  }, [lastMessage]);


  return (
    <ExploreSSEContext.Provider
      value={{ data, followedData, invested, holdingsSummary, indicesData, ready }}
    >
      {children}
    </ExploreSSEContext.Provider>
  );
}

export function useExploreSSE() {
  const ctx = useContext(ExploreSSEContext);
  if (!ctx) throw new Error("useExploreSSE outside provider");
  return ctx;
}
