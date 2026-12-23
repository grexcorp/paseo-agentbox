import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useProjects, useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  ExternalLink,
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { catalogRpc } from "../shared/rpc";
import {
  gitUrlProblem,
  infisicalUrlProblem,
  proxyUrlProblem,
  sessionTtlProblem,
  withoutAssignments,
  type Settings,
} from "../shared/settings";
import {
  afterDiscard,
  afterSave,
  applyDraft,
  changedFields,
  keptOf,
  parseGitUrls,
  restoreDraft,
  toDraft,
  withEdit,
  type Draft,
  type DraftState,
  type Field,
  type KeptDraft,
} from "./draft";
import { connectionTestRows, useConnectionTest } from "./connection-test";
import { connectionState } from "./connection-state";
import { useSbLists } from "./connections-sheet-reads";
import { CredentialsCard, useCredentialStatus } from "./credentials";
import { CATALOG_KEY } from "./keys";
import { ProjectsSection } from "./project-services";
import { useProxyCaRows } from "./proxy-ca";
import { readCatalogAnew } from "./read-again";
import { RemoveRow, type RemoveDialog } from "./remove-row";
import { goneProjects, removedProjectsView } from "./removed-projects";
import { useSettingsUpdater, useVaultSettings } from "./settings-store";
import { resetAndSay, resetOffered, SETTINGS_TEXTS } from "./settings-update";
import { LearnMore, Prose, SaveLine, StatusPill } from "./visuals";
import { SAVE_TEXTS } from "./ui-texts";
import { SoftPart } from "./soft";
import { messageOf } from "../shared/one-line";
import { SETUP_GUIDE_URL } from "./setup-view";

const FIELD_LABELS: Record<Field, string> = {
  infisicalUrl: "Infisical URL",
  projectId: "project ID",
  proxyUrl: "proxy URL",
  gitUrls: "Git addresses",
  sessionTtlHours: "session lifetime",
  clientIdFile: "client ID file",
  clientSecretFile: "client secret file",
  caFile: "proxy CA file",
};

/** Fields of the Infisical connection; saving one revokes every session of the host. */
const CONNECTION_FIELDS: Field[] = ["infisicalUrl", "projectId", "clientIdFile", "clientSecretFile"];

const SECTION_FIELDS: Record<"infisical" | "proxy" | "advanced", Field[]> = {
  infisical: ["infisicalUrl", "projectId"],
  proxy: ["proxyUrl", "gitUrls", "sessionTtlHours"],
  advanced: ["clientIdFile", "clientSecretFile", "caFile"],
};

const PROJECTS_INFO =
  "Each project's agents, terminals and setup commands get a session for exactly its bundles. " +
  "This only separates projects whose agents cannot read each other, such as separate containers or users; " +
  "otherwise every agent can read the others' environment, these settings and the credential files.";

function draftProblems(d: Draft): Record<string, string | null> {
  const git = parseGitUrls(d.gitUrls)
    .map((u) => {
      const p = gitUrlProblem(u);
      return p ? `${u}: ${p}` : null;
    })
    .filter(Boolean);
  return {
    infisicalUrl: d.infisicalUrl ? infisicalUrlProblem(d.infisicalUrl) : "Required",
    proxyUrl: proxyUrlProblem(d.proxyUrl),
    sessionTtlHours: sessionTtlProblem(d.sessionTtlHours),
    gitUrls: git.length > 0 ? git.join("; ") : null,
  };
}

/** Unsaved edits per host, kept while the plugin is loaded, for when the page opens again. */
const keptDrafts = new Map<string, KeptDraft>();

function keepDraft(hostId: string, state: DraftState | null): void {
  const kept = keptOf(state);
  if (kept) keptDrafts.set(hostId, kept);
  else keptDrafts.delete(hostId);
}

/**
 * Saves under way per host. The inputs stay locked while one runs, also on a page opened again
 * meanwhile, which takes up the kept draft only once the save has ended and updated it.
 */
const savesUnderWay = new Map<string, Promise<boolean>>();

/** What Reset asks, offered while the saved settings cannot be read. */
const RESET_SETTINGS: RemoveDialog = {
  open: "Reset…",
  title: "Restore the Default Settings?",
  text: [
    "The connection to Infisical, the services chosen for each project and the defaults are cleared on this host. The stored client ID and secret stay.",
    "This host's sessions are revoked, so running agents get no services until the connection is set up again.",
  ],
  confirm: "Restore Defaults",
};

const EMPTY_PATHS = { clientIdFile: "", clientSecretFile: "" } as Settings;

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url || "not set";
  }
}

export function SettingsScreen(props: PluginSurfaceProps) {
  // One instance per host, so a kept draft never moves to another host's page.
  return <HostSettings key={props.host.id} {...props} />;
}

function HostSettings({ theme, host }: PluginSurfaceProps) {
  const settings = useVaultSettings();
  const update = useSettingsUpdater(settings);
  const toast = useToast();
  const queryClient = useQueryClient();
  const getCatalog = useRpc(catalogRpc);
  const catalog = useQuery({ queryKey: CATALOG_KEY, queryFn: () => getCatalog({}) });
  const projectRefs = useProjects({ hosts: [host.id] }) as ReadonlyArray<{ id: string }>;
  const connectionTest = useConnectionTest();
  // The edits and the saved values they started from: a save writes only the fields edited since,
  // so it does not undo what the credentials form or another client saved in the meantime.
  const [edits, setEdits] = useState<DraftState | null>(null);
  // While a save runs every control that writes the draft or the settings below is locked, so the
  // draft cannot change before the save has ended.
  const [saving, setSaving] = useState(() => savesUnderWay.has(host.id));
  // Refreshes under way on this page.
  const [refreshing, setRefreshing] = useState(0);
  // Once set up, the setup sections fold away behind one row; they stay open while not set up.
  const [showSetup, setShowSetup] = useState(false);
  // While not set up, Behavior and Advanced fold away behind a row of their own.
  const [showExtras, setShowExtras] = useState(false);
  // Inputs keep their own text; a new key resets them after save or discard.
  const [formKey, setFormKey] = useState(0);

  // Opened again while a save of the page closed before runs: locked until it has ended.
  useEffect(() => {
    let live = true;
    void savesUnderWay.get(host.id)?.then(() => {
      if (live) setSaving(false);
    });
    return () => {
      live = false;
    };
  }, [host.id]);

  const values = settings.status === "ready" ? (settings.values as Settings) : null;
  // Which saved projects are gone is for Paseo's own list to say, asked only when the app does not hold one of them.
  const ownLists = Object.keys(values?.assignments ?? {});
  const held = new Set(projectRefs.map((r) => r.id));
  const paseoLists = useSbLists(
    ownLists.some((id) => !held.has(id)),
    true,
  );
  // Settings screens get no "leave anyway?" prompt from Paseo, so unsaved edits are kept when the
  // page closes and put back over the current saved values when it opens again.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !values || saving) return;
    restored.current = true;
    const kept = keptDrafts.get(host.id);
    if (!kept) return;
    setEdits(restoreDraft(toDraft(values), kept));
    setShowSetup(true);
    setFormKey((k) => k + 1);
  }, [values, saving, host.id]);
  useEffect(() => {
    if (restored.current) keepDraft(host.id, edits);
  }, [edits, host.id]);
  const caRows = useProxyCaRows(values?.proxyUrl ?? "", values?.caFile ?? "", theme, saving);
  const credentials = useCredentialStatus(values ?? EMPTY_PATHS);
  const current = edits?.draft ?? (values ? toDraft(values) : null);
  const changed = changedFields(edits);
  const unsaved = changed.length > 0;
  // The identity form writes the credential paths; show them in Advanced unless the user is editing.
  const credentialPaths = values ? `${values.clientIdFile}\n${values.clientSecretFile}` : "";
  useEffect(() => {
    if (!edits) setFormKey((k) => k + 1);
  }, [credentialPaths]);
  // A draft with nothing changed is dropped, so saved values from elsewhere show up again.
  const edit = useCallback(
    (key: Field) => (value: string) => {
      setShowSetup(true);
      setEdits((s) => withEdit(s, toDraft(values!), key, value));
    },
    [values],
  );

  const refreshCatalog = useCallback(async () => {
    setRefreshing((n) => n + 1);
    const failed = await readCatalogAnew(queryClient, () => getCatalog({ refresh: true }));
    setRefreshing((n) => n - 1);
    if (failed !== null) toast.error(messageOf(failed));
  }, [getCatalog, queryClient, toast]);

  /** Saves the given edited fields, or all of them; other edits stay in the draft. */
  const save = useCallback(
    async (only?: Field[]) => {
      if (!edits) return;
      const fields = changedFields(edits).filter((k) => !only || only.includes(k));
      if (fields.length === 0) return;
      const problems = draftProblems(edits.draft) as Partial<Record<Field, string | null>>;
      if (fields.some((k) => problems[k])) {
        toast.error("Fix the marked fields first");
        return;
      }
      setSaving(true);
      const next = afterSave(edits, fields);
      const saved = (async () => {
        const ok = await update((v) => applyDraft(v, edits.draft, fields)).catch(() => false);
        // The page may be closed by now; the kept draft must not bring saved edits back.
        if (ok) keepDraft(host.id, next);
        savesUnderWay.delete(host.id);
        return ok;
      })();
      savesUnderWay.set(host.id, saved);
      const ok = await saved;
      setSaving(false);
      if (ok) {
        setEdits(next);
        if (!next) setFormKey((k) => k + 1);
        toast.show(SAVE_TEXTS.saved, { variant: "success" });
        setTimeout(() => void refreshCatalog(), 500);
      } else toast.error(SETTINGS_TEXTS.notSaved);
    },
    [edits, update, toast, refreshCatalog, host.id],
  );

  /** Drops the edits to the given fields; the inputs show the saved values again. */
  const discard = useCallback(
    (only: Field[]) => {
      if (!edits || !values) return;
      setEdits(afterDiscard(edits, toDraft(values), only));
      setFormKey((k) => k + 1);
    },
    [edits, values],
  );

  const set = useCallback(
    (change: Partial<Settings>) => {
      void update((v) => ({ ...v, ...change })).then((ok) => {
        if (!ok) toast.error(SETTINGS_TEXTS.notSaved);
      });
    },
    [update, toast],
  );

  if (settings.status === "loading") return <Loading />;
  if (settings.status !== "ready" || !values || !current) {
    // The reset is shown exactly where the document is offered one (D5).
    const resetOffer = resetOffered(settings);
    return (
      <SettingsSection title="Status">
        <SettingsCard>
          <SettingsRow
            label="The settings cannot be read"
            error={"error" in settings ? String(settings.error) : "Settings unavailable"}
          >
            <StatusPill tone="danger" label="Error" theme={theme} />
          </SettingsRow>
          <SettingsAction label="Read them again" actionLabel="Reload" onPress={() => void settings.reload()} />
          {resetOffer !== null ? (
            <RemoveRow
              label="Restore the default settings"
              hint="Clears the Agent Vault settings on this host; Claude accounts, messages and groups stay"
              dialog={RESET_SETTINGS}
              write={() => resetAndSay(resetOffer, toast)}
              theme={theme}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
    );
  }

  const problems = draftProblems(current);
  const labels = (fields: Field[]) => fields.map((k) => FIELD_LABELS[k]).join(", ");
  const revokes = (fields: Field[]) => fields.some((k) => CONNECTION_FIELDS.includes(k));
  /** The save line at the end of a section's fields (L20): it saves and discards that section's fields only. */
  const sectionSave = (section: keyof typeof SECTION_FIELDS) => {
    const fields = changed.filter((k) => SECTION_FIELDS[section].includes(k));
    return (
      <SaveLine
        key="save"
        unsaved={fields.length === 0 ? null : labels(fields)}
        hint={revokes(fields) ? "Saving revokes every session of this host" : undefined}
        saving={saving}
        onSave={() => void save(fields)}
        onDiscard={() => discard(fields)}
        theme={theme}
      />
    );
  };
  const stale = goneProjects(ownLists, paseoLists.latest, projectRefs);
  const cat = catalog.data;
  const head = connectionState(
    cat,
    catalog.isError ? messageOf(catalog.error) : null,
    connectionTest.result,
    connectionTest.settings,
  );
  // Projects can be listed while the service list fails or is not read yet; the dialog then says why.
  const ready = !!cat && head.complete;
  const catalogProblem = cat
    ? (cat.error ?? (cat.fetchedAt ? null : "The service list has not been read yet; refresh it under Status"))
    : null;
  const proxyIsPlain = current.proxyUrl.startsWith("http://");
  // Not set up: only the steps are open, in their order (Infisical, Machine identity, Proxy); Projects is not shown,
  // Behavior and Advanced fold behind their own row. Set up, a failure to read the services keeps them folded too.
  const notSetUp = head.steps;
  const setupOpen = notSetUp || showSetup || unsaved;
  const extrasUnsaved = changed.some((k) => SECTION_FIELDS.advanced.includes(k));
  const extrasOpen = !notSetUp || showExtras || extrasUnsaved;
  const readFailed = head.retry;
  const formPaths = credentials.data?.inUse === true && !credentials.data.setByHand;

  return (
    <>
      <SettingsSection title="Status">
        <SettingsCard>
          <SettingsRow label={head.label} hint={head.hint}>
            <StatusPill tone={head.tone} label={head.pill} theme={theme} />
          </SettingsRow>
          {head.detail === null ? null : (
            <LearnMore theme={theme}>
              <Prose lines={[head.detail]} theme={theme} />
            </LearnMore>
          )}
          <SettingsAction
            label="Service list"
            hint={
              readFailed
                ? "Read it again once Infisical answers"
                : "Read again after you granted or changed bundles in Infisical"
            }
            actionLabel={refreshing > 0 ? "Refreshing…" : readFailed ? "Try Again" : "Refresh"}
            disabled={refreshing > 0}
            onPress={() => void refreshCatalog()}
          />
          {connectionTestRows(connectionTest, theme, unsaved)}
        </SettingsCard>
      </SettingsSection>

      {notSetUp ? null : (
        <SettingsSection title="Projects" info={PROJECTS_INFO}>
          {ready ? (
            // Cached data stays while a refetch fails, so an open dialog is not torn down.
            <ProjectsSection
              hostId={host.id}
              values={values}
              update={update}
              services={cat.services}
              catalogError={catalogProblem}
              theme={theme}
            />
          ) : (
            <SettingsCard>
              {cat ? (
                <SettingsRow
                  label="Set up the connection first"
                  hint="Projects get their bundles here once Status says Connected"
                />
              ) : catalog.isError ? (
                <SettingsRow label="Cannot ask the plugin" error={messageOf(catalog.error)} />
              ) : (
                <SettingsRow label="Loading…" />
              )}
            </SettingsCard>
          )}
        </SettingsSection>
      )}

      {stale.length > 0 ? (
        <SettingsSection
          title="Removed projects"
          info="Projects that no longer exist on this host but still have services assigned"
        >
          <SettingsCard>
            <RemoveRow
              {...removedProjectsView(values, stale)}
              // Which projects are gone is asked again on each visit; nothing is deleted on the answer before it.
              disabled={paseoLists.settled.state !== "read"}
              write={async () => {
                const ok = await update((v) => withoutAssignments(v, stale));
                if (!ok) toast.error(SETTINGS_TEXTS.notSaved);
                return ok;
              }}
              theme={theme}
            />
          </SettingsCard>
        </SettingsSection>
      ) : null}

      <SettingsSection title="Setup">
        <SettingsCard>
          <SettingsRow label="Setup guide" hint="Where to click in Infisical, step by step">
            <ExternalLink href={SETUP_GUIDE_URL}>Setup</ExternalLink>
          </SettingsRow>
          {notSetUp ? null : (
            <SettingsAction
              label="Connection settings"
              hint={
                showSetup && unsaved
                  ? "Save or discard your changes before you hide them"
                  : `${hostOf(values.infisicalUrl)} · proxy ${hostOf(values.proxyUrl)} · Infisical, machine identity, proxy, behavior and advanced`
              }
              actionLabel={setupOpen ? "Less" : "More"}
              disabled={setupOpen && unsaved}
              onPress={() => setShowSetup(!setupOpen)}
            />
          )}
        </SettingsCard>
      </SettingsSection>

      <SoftPart open={setupOpen}>
        <SettingsSection title="Infisical" info="Where the Agent Vault project lives">
          <SettingsCard key={`infisical-${formKey}`}>
            <SettingsInput
              label="Infisical URL"
              hint="app.infisical.com, eu.infisical.com or your own instance"
              initialValue={current.infisicalUrl}
              placeholder="e.g. https://app.infisical.com"
              onChangeText={edit("infisicalUrl")}
              disabled={saving}
              error={problems.infisicalUrl}
            />
            <SettingsInput
              label="Agent Vault project ID"
              hint="Project settings in Infisical"
              initialValue={current.projectId}
              placeholder="e.g. 2f9c41d0-1b7e-…"
              onChangeText={edit("projectId")}
              disabled={saving}
            />
            {sectionSave("infisical")}
          </SettingsCard>
        </SettingsSection>

        <SettingsSection
          title="Machine identity"
          info="An Infisical machine identity with Universal Auth, added to the Agent Vault project as Member, with the bundles this host may hand out granted to it"
        >
          <CredentialsCard
            theme={theme}
            values={values}
            update={update}
            afterStore={(saved) => {
              setShowSetup(true);
              connectionTest.stored(saved);
            }}
          />
        </SettingsSection>

        <SettingsSection title="Proxy">
          <SettingsCard key={`proxy-${formKey}`}>
            <SettingsInput
              label="Proxy URL"
              hint={
                proxyIsPlain
                  ? "Without TLS the session token crosses the network in clear text. Use this only in a private network."
                  : "Scheme, host and port"
              }
              initialValue={current.proxyUrl}
              placeholder="e.g. http://192.0.2.10:17323"
              onChangeText={edit("proxyUrl")}
              disabled={saving}
              error={problems.proxyUrl}
            />
            {caRows}
            <SettingsInput
              label="Git addresses through the proxy"
              hint="Separate several with commas, such as https://github.com/acme/, https://git.example.com/. Other addresses connect directly. Needs Git 2.31 or later."
              initialValue={current.gitUrls}
              onChangeText={edit("gitUrls")}
              disabled={saving}
              error={problems.gitUrls}
            />
            <SettingsInput
              label="Session lifetime in hours"
              hint="A session is reused until less than half of it is left"
              initialValue={current.sessionTtlHours}
              onChangeText={edit("sessionTtlHours")}
              disabled={saving}
              error={problems.sessionTtlHours}
            />
            {sectionSave("proxy")}
          </SettingsCard>
        </SettingsSection>

        {notSetUp ? (
          <SettingsSection title="More settings">
            <SettingsCard>
              <SettingsAction
                label="Behavior and advanced"
                hint={
                  extrasOpen && extrasUnsaved
                    ? "Save or discard your changes before you hide them"
                    : "What happens when no session can be fetched, the credential files and the proxy CA's path"
                }
                actionLabel={extrasOpen ? "Less" : "More"}
                disabled={extrasOpen && extrasUnsaved}
                onPress={() => setShowExtras(!extrasOpen)}
              />
            </SettingsCard>
          </SettingsSection>
        ) : null}

        <SoftPart open={extrasOpen}>
          <SettingsSection title="Behavior">
            <SettingsCard>
              <SettingsSelect
                label="When no session can be fetched"
                value={values.onFailure}
                options={[
                  { label: "Start without services", value: "start-without" },
                  { label: "Refuse the start", value: "block" },
                ]}
                onValueChange={(onFailure) => set({ onFailure })}
                disabled={saving}
                hint="Starting without services is the safe default: no access, and the panel shows the error"
              />
              <SettingsSwitch
                label="Also set as general proxy"
                hint="Adds HTTPS_PROXY, HTTP_PROXY and CA variables. If the proxy only lets service hosts through, agents can no longer reach their own model."
                value={values.generalProxy}
                onValueChange={(generalProxy) => set({ generalProxy })}
                disabled={saving}
              />
              <SettingsSwitch
                label="Project name in Infisical"
                hint="Writes the Paseo project name into the session label and metadata, which stay in Infisical's logs"
                value={values.includeProjectName}
                onValueChange={(includeProjectName) => set({ includeProjectName })}
                disabled={saving}
              />
            </SettingsCard>
          </SettingsSection>

          <SettingsSection
            title="Advanced"
            info="Only needed when you manage the credential files yourself, or agents see the CA at another path"
          >
            <SettingsCard key={`advanced-${formKey}`}>
              <SettingsInput
                label="Client ID file"
                hint={
                  formPaths
                    ? "Written by the Machine identity form; delete the credentials there to set your own file"
                    : "A file you manage, such as one from systemd LoadCredential ($CREDENTIALS_DIRECTORY works). With paths here, the identity form stores nothing."
                }
                initialValue={current.clientIdFile}
                placeholder="e.g. /run/secrets/client-id"
                onChangeText={edit("clientIdFile")}
                disabled={saving}
              />
              <SettingsInput
                label="Client secret file"
                hint={
                  formPaths
                    ? "Written by the Machine identity form. The settings hold the path only, never the secret."
                    : "The settings hold the path only, never the secret"
                }
                initialValue={current.clientSecretFile}
                placeholder="e.g. /run/secrets/secret"
                onChangeText={edit("clientSecretFile")}
                disabled={saving}
              />
              <SettingsInput
                label="Proxy CA file, as agents see it"
                hint="Empty: fetched from the proxy. Set a path when agents see the CA elsewhere, such as inside a container; the plugin does not check it."
                initialValue={current.caFile}
                placeholder="e.g. /etc/ssl/proxy-ca.pem"
                onChangeText={edit("caFile")}
                disabled={saving}
              />
              <SettingsRow
                label="Host ID"
                hint={`${cat?.hostId ?? "…"}. Stored in each session's metadata, to find this host's leftover sessions after a crash.`}
              />
              {sectionSave("advanced")}
            </SettingsCard>
          </SettingsSection>
        </SoftPart>
      </SoftPart>
    </>
  );
}
