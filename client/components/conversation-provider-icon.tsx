import React from "react";
import { useAgent, usePaseo } from "@getpaseo/plugin/client";
import * as HostUi from "@getpaseo/plugin/client/ui";
import { KNOWN_PROVIDER_ICON_NAMES } from "@getpaseo/protocol/provider-icon-names";

const empty = new Set<string>();
const Catalog = React.createContext({ hostId: undefined as string | undefined, customIcons: empty });

/** Read custom icon availability once per screen. Paseo itself supplies the artwork and color. */
export function ConversationProviderCatalog({ hostId, children }: React.PropsWithChildren<{ hostId: string }>) {
  const { providers } = usePaseo();
  const [catalog, setCatalog] = React.useState<{ hostId: string; customIcons: Set<string> }>();
  React.useEffect(() => {
    if (!HostUi.ProviderIcon || typeof providers?.snapshot !== "function") return;
    let current = true;
    void Promise.resolve().then(() => providers.snapshot()).then(({ entries }) => {
      if (current) setCatalog({ hostId, customIcons: new Set(entries.filter(entry => entry.iconSvg?.trim()).map(entry => entry.provider)) });
    }).catch(() => {});
    return () => { current = false; };
  }, [hostId, providers]);

  const value = catalog?.hostId === hostId ? catalog : { hostId, customIcons: empty };
  return <Catalog.Provider value={value}>{children}</Catalog.Provider>;
}

export function ConversationProviderIcon({ provider }: { provider?: string | null }) {
  const { hostId, customIcons } = React.useContext(Catalog);
  const Icon = HostUi.ProviderIcon;
  // The host falls back to a generic icon for unknown IDs. Leave even that out of these rows.
  if (!Icon || !provider || (!KNOWN_PROVIDER_ICON_NAMES.includes(provider) && !customIcons.has(provider))) return null;
  return <Icon provider={provider} hostId={hostId} size={14} />;
}

export function AgentConversationIcon({ agentId }: { agentId: string }) {
  const provider = useAgent(agentId, agent => agent.provider);
  return <ConversationProviderIcon provider={provider} />;
}
