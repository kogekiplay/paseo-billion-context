import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  useRpc, useTranslation, type PluginSurfaceProps, type SettingsState,
} from "@getpaseo/plugin/client";
import {
  Icon, SettingsCard, SettingsSection, SettingsSwitch, useToast,
} from "@getpaseo/plugin/client/ui";
import { biliInstallRpc, type BiliInstallState } from "../shared/bili-install.ts";
import type { settingsSchema } from "../shared/settings.ts";
import { messages } from "./messages.ts";

type AnySettingsState = SettingsState<typeof settingsSchema>;
type ReadySettingsState = Extract<AnySettingsState, { status: "ready" }>;
type InstallErrorCode = NonNullable<BiliInstallState["error"]>;
type BusyAction = "idle" | "check" | "install" | "save" | "restore";
type PendingSaveReason = "save_failed" | "conflict" | "dirty" | "external";

export interface DraftStatus {
  dirty: boolean;
  managed: boolean;
}

interface SwitchRecord {
  version: string | null;
  binary: string;
  previousBinary: string;
}

interface PendingManualSave {
  reason: PendingSaveReason;
  binary: string;
  previousBinary: string;
}

export interface BiliInstallController {
  result: BiliInstallState | null;
  lastAttempt: "check" | "install" | null;
  busyAction: BusyAction;
  lastSwitch: SwitchRecord | null;
  pendingManualSave: PendingManualSave | null;
  restoreError: boolean;
  restoredBinary: string | null;
  check: () => Promise<void>;
  install: () => Promise<void>;
  restorePrevious: () => Promise<void>;
}

const POLL_INTERVAL_MS = 500;

const ERROR_MESSAGE_KEYS = {
  network: "biliInstallErrorNetwork",
  release: "biliInstallErrorRelease",
  integrity: "biliInstallErrorIntegrity",
  npm: "biliInstallErrorNpm",
  verify: "biliInstallErrorVerify",
  filesystem: "biliInstallErrorFilesystem",
  busy: "biliInstallErrorBusy",
  settings: "biliInstallErrorSettings",
  external: "biliInstallErrorExternal",
  outdated: "biliInstallErrorOutdated",
  changed: "biliInstallErrorChanged",
  cancelled: "biliInstallErrorCancelled",
} as const satisfies Record<InstallErrorCode, string>;

function networkFailure(prev: BiliInstallState | null): BiliInstallState {
  return {
    phase: "error",
    current: prev?.current ?? null,
    latest: prev?.latest ?? null,
    relation: prev?.relation ?? "unknown",
    error: "network",
  };
}

function mergeProgress(prev: BiliInstallState | null, next: BiliInstallState): BiliInstallState {
  return {
    ...next,
    current: next.current ?? prev?.current ?? null,
    latest: next.latest ?? prev?.latest ?? null,
  };
}

export function useBiliInstallController(
  state: AnySettingsState,
  draftStatusRef: MutableRefObject<DraftStatus>,
): BiliInstallController {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const callInstall = useRpc(biliInstallRpc);

  const [result, setResult] = useState<BiliInstallState | null>(null);
  const [lastAttempt, setLastAttempt] = useState<"check" | "install" | null>(null);
  const [busyAction, setBusyAction] = useState<BusyAction>("idle");
  const [lastSwitch, setLastSwitch] = useState<SwitchRecord | null>(null);
  const [pendingManualSave, setPendingManualSave] = useState<PendingManualSave | null>(null);
  const [restoreError, setRestoreError] = useState(false);
  const [restoredBinary, setRestoredBinary] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const inFlightRef = useRef<BusyAction>("idle");
  const runIdRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoCheckDoneRef = useRef(false);
  const stateRef = useRef(state);
  const resultRef = useRef(result);
  const lastSwitchRef = useRef(lastSwitch);
  const expectedSavedBinaryRef = useRef<string | null>(null);
  const prevObservedBinaryRef = useRef<string | null>(state.status === "ready" ? state.values.binary : null);

  stateRef.current = state;
  resultRef.current = result;
  lastSwitchRef.current = lastSwitch;

  const clearPollTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const isActiveRun = (runId: number) => mountedRef.current && runIdRef.current === runId;

  const finishRun = useCallback((runId: number) => {
    if (runIdRef.current !== runId) return;
    inFlightRef.current = "idle";
    if (mountedRef.current) setBusyAction("idle");
  }, []);

  // Reset in-flight guards on cleanup so React StrictMode mount -> cleanup -> remount never stalls.
  useEffect(() => {
    mountedRef.current = true;
    if (inFlightRef.current === "idle") setBusyAction("idle");
    return () => {
      mountedRef.current = false;
      runIdRef.current += 1;
      inFlightRef.current = "idle";
      clearPollTimer();
    };
  }, [clearPollTimer]);

  const savedBinary = state.status === "ready" ? state.values.binary : null;
  useEffect(() => {
    if (savedBinary === null) return;
    if (prevObservedBinaryRef.current === null) {
      prevObservedBinaryRef.current = savedBinary;
      return;
    }
    if (savedBinary === prevObservedBinaryRef.current) return;
    prevObservedBinaryRef.current = savedBinary;
    if (expectedSavedBinaryRef.current === savedBinary) {
      expectedSavedBinaryRef.current = null;
      return;
    }
    if (inFlightRef.current === "idle") {
      setResult(null);
      setLastAttempt(null);
      setLastSwitch(null);
      setPendingManualSave(null);
      setRestoreError(false);
      setRestoredBinary(null);
    }
  }, [savedBinary]);

  const saveBinary = useCallback(async (
    currentState: ReadySettingsState,
    binary: string,
    mode: "save" | "restore",
    runId: number,
  ): Promise<boolean | null> => {
    inFlightRef.current = mode;
    setBusyAction(mode);
    expectedSavedBinaryRef.current = binary;
    let ok = false;
    try {
      ok = await currentState.save({ ...currentState.values, binary }, currentState.revision);
    } catch {
      ok = false;
    }
    if (!isActiveRun(runId)) {
      expectedSavedBinaryRef.current = null;
      return null;
    }
    if (!ok) expectedSavedBinaryRef.current = null;
    return ok;
  }, []);

  const applyInstalledBinary = useCallback(async (
    installedState: BiliInstallState,
    startedRevision: string,
    previousBinary: string,
    runId: number,
  ) => {
    if (!isActiveRun(runId)) return;
    const binary = installedState.binary;
    if (!binary) {
      setResult({ ...installedState, phase: "error", error: installedState.error ?? "verify" });
      finishRun(runId);
      return;
    }

    const currentState = stateRef.current;
    const draft = draftStatusRef.current;
    const skipReason: PendingSaveReason | null =
      currentState.status !== "ready" || currentState.revision !== startedRevision ? "conflict"
      : currentState.values.mode !== "managed" || !draft.managed ? "external"
      : draft.dirty || currentState.saving ? "dirty"
      : null;

    if (skipReason) {
      setResult(installedState);
      setPendingManualSave({ reason: skipReason, binary, previousBinary });
      finishRun(runId);
      return;
    }

    const readyState = currentState as ReadySettingsState;
    const ok = await saveBinary(readyState, binary, "save", runId);
    if (ok === null) return;

    const version = installedState.latest ?? installedState.current ?? null;
    if (ok) {
      setPendingManualSave(null);
      setRestoreError(false);
      setRestoredBinary(null);
      setLastSwitch({ version, binary, previousBinary });
      setResult({
        phase: "ready",
        current: version ?? installedState.current,
        latest: installedState.latest,
        relation: version && installedState.latest ? "current" : installedState.relation,
      });
      toast.show(
        version ? t("biliInstallSaved", { version }) : t("biliInstallSavedGeneric"),
        { variant: "success" },
      );
    } else {
      setResult(installedState);
      setPendingManualSave({ reason: "save_failed", binary, previousBinary });
    }
    finishRun(runId);
  }, [draftStatusRef, finishRun, saveBinary, t, toast]);

  const pollJob = useCallback((
    jobId: string,
    startedRevision: string,
    previousBinary: string,
    runId: number,
  ) => {
    clearPollTimer();
    timerRef.current = setTimeout(async () => {
      timerRef.current = null;
      if (!isActiveRun(runId)) return;
      try {
        const next = await callInstall({ action: "status", jobId });
        if (!isActiveRun(runId)) return;
        if (next.phase === "installing") {
          setResult((prev) => mergeProgress(prev, next));
          pollJob(jobId, startedRevision, previousBinary, runId);
          return;
        }
        if (next.phase === "installed") {
          await applyInstalledBinary(next, startedRevision, previousBinary, runId);
          return;
        }
        setResult(next);
        finishRun(runId);
      } catch {
        if (!isActiveRun(runId)) return;
        setResult((prev) => networkFailure(prev));
        finishRun(runId);
      }
    }, POLL_INTERVAL_MS);
  }, [applyInstalledBinary, callInstall, clearPollTimer, finishRun]);

  const runCheck = useCallback(async (auto = false) => {
    const currentState = stateRef.current;
    if (inFlightRef.current !== "idle") return;
    if (currentState.status !== "ready" || currentState.saving || currentState.values.mode !== "managed") return;

    const runId = ++runIdRef.current;
    inFlightRef.current = "check";
    setLastAttempt("check");
    setBusyAction("check");
    setRestoreError(false);
    setRestoredBinary(null);
    try {
      const next = await callInstall({ action: "check" });
      if (!isActiveRun(runId)) return;
      if (auto) autoCheckDoneRef.current = true;
      setResult(next);
    } catch {
      if (!isActiveRun(runId)) return;
      if (auto) autoCheckDoneRef.current = true;
      setResult((prev) => networkFailure(prev));
    } finally {
      finishRun(runId);
    }
  }, [callInstall, finishRun]);

  const check = useCallback(() => runCheck(false), [runCheck]);

  const install = useCallback(async () => {
    const currentState = stateRef.current;
    const draft = draftStatusRef.current;
    const currentResult = resultRef.current;
    if (inFlightRef.current !== "idle") return;
    if (currentState.status !== "ready" || currentState.saving) return;
    if (currentState.values.mode !== "managed" || !draft.managed || draft.dirty) return;
    if (
      currentResult?.relation === "ahead"
      || currentResult?.relation === "current"
      || currentResult?.error === "outdated"
      || currentResult?.error === "changed"
    ) return;

    const startedRevision = currentState.revision;
    const previousBinary = currentState.values.binary;
    const expectedVersion = currentResult?.latest ?? undefined;
    const runId = ++runIdRef.current;
    inFlightRef.current = "install";
    setLastAttempt("install");
    setBusyAction("install");
    setPendingManualSave(null);
    setRestoreError(false);
    setRestoredBinary(null);

    try {
      const next = await callInstall({
        action: "install",
        confirmed: true,
        revision: startedRevision,
        ...(expectedVersion ? { expectedVersion } : {}),
      });
      if (!isActiveRun(runId)) return;
      if (next.phase === "installing") {
        if (!next.jobId) {
          setResult({ ...next, phase: "error", error: next.error ?? "verify" });
          finishRun(runId);
          return;
        }
        setResult((prev) => mergeProgress(prev, next));
        pollJob(next.jobId, startedRevision, previousBinary, runId);
        return;
      }
      if (next.phase === "installed") {
        await applyInstalledBinary(next, startedRevision, previousBinary, runId);
        return;
      }
      setResult(next);
      finishRun(runId);
    } catch {
      if (!isActiveRun(runId)) return;
      setResult((prev) => networkFailure(prev));
      finishRun(runId);
    }
  }, [applyInstalledBinary, callInstall, draftStatusRef, finishRun, pollJob]);

  const restorePrevious = useCallback(async () => {
    const record = lastSwitchRef.current;
    const currentState = stateRef.current;
    const draft = draftStatusRef.current;
    if (!record || inFlightRef.current !== "idle") return;
    if (currentState.status !== "ready" || currentState.saving) return;
    if (currentState.values.mode !== "managed" || !draft.managed || draft.dirty) return;
    if (currentState.values.binary !== record.binary) return;

    const runId = ++runIdRef.current;
    setRestoreError(false);
    const ok = await saveBinary(currentState, record.previousBinary, "restore", runId);
    if (ok === null) return;

    if (ok) {
      setLastSwitch(null);
      setPendingManualSave(null);
      setResult(null);
      setLastAttempt(null);
      setRestoreError(false);
      setRestoredBinary(record.previousBinary);
      toast.show(t("biliInstallRestored"), { variant: "success" });
    } else {
      setRestoreError(true);
      toast.error(t("saveError"));
    }
    finishRun(runId);
  }, [draftStatusRef, finishRun, saveBinary, t, toast]);

  // Auto-check at most once when opening settings in managed mode with biliCheckUpdates saved on.
  // Never downloads or installs automatically.
  const readyMode = state.status === "ready" ? state.values.mode : null;
  const readyCheckUpdates = state.status === "ready" ? state.values.biliCheckUpdates : false;
  useEffect(() => {
    if (state.status !== "ready" || autoCheckDoneRef.current) return;
    if (readyMode === "managed" && readyCheckUpdates) {
      void runCheck(true);
    } else {
      autoCheckDoneRef.current = true;
    }
  }, [readyCheckUpdates, readyMode, runCheck, state.status]);

  return useMemo(() => ({
    result,
    lastAttempt,
    busyAction,
    lastSwitch,
    pendingManualSave,
    restoreError,
    restoredBinary,
    check,
    install,
    restorePrevious,
  }), [result, lastAttempt, busyAction, lastSwitch, pendingManualSave, restoreError, restoredBinary, check, install, restorePrevious]);
}

export function BiliInstallSection({
  controller,
  state,
  dirty,
  checkUpdates,
  onCheckUpdatesChange,
  theme,
  host,
  layout,
}: {
  controller: BiliInstallController;
  state: ReadySettingsState;
  dirty: boolean;
  checkUpdates: boolean;
  onCheckUpdatesChange: (value: boolean) => void;
  theme?: PluginSurfaceProps["theme"];
  host?: PluginSurfaceProps["host"];
  layout?: PluginSurfaceProps["layout"];
}) {
  const { t, locale } = useTranslation(messages);
  const {
    result, lastAttempt, busyAction, lastSwitch, pendingManualSave, restoreError, restoredBinary,
  } = controller;

  const colors = theme?.colors;
  const fontSm = theme?.fontSize?.sm ?? 12;
  const fontBase = theme?.fontSize?.base ?? 14;
  const compact = layout?.compact ?? false;
  const busy = busyAction !== "idle" || state.saving;
  const savedManaged = state.values.mode === "managed";

  const configuredLabel = !result
    ? t("biliInstallUnchecked")
    : result.current ?? t("biliInstallCustom");
  const latestLabel = !result || (result.phase === "installing" && !result.latest)
    ? "—"
    : result.latest ?? t("biliInstallUnavailable");

  const canOfferInstall = result?.relation !== "ahead"
    && result?.relation !== "current"
    && result?.error !== "outdated"
    && result?.error !== "changed";
  const checkDisabled = busy || !savedManaged;
  const installDisabled = busy || !savedManaged || dirty || !canOfferInstall;

  const checkLabel = busyAction === "check"
    ? t("biliInstallChecking")
    : lastAttempt === "check" && result?.phase === "error"
      ? t("biliInstallRetryCheck")
      : t("biliInstallCheck");
  const installLabel = busyAction === "install"
    ? t("biliInstallInstalling")
    : busyAction === "save"
      ? t("biliInstallSaving")
      : (lastAttempt === "install" && (result?.phase === "error" || pendingManualSave !== null))
        ? t("biliInstallRetry")
        : result?.latest && result.current && result.relation === "available"
          ? t("biliInstallUpgradeTo", { version: result.latest })
          : result?.latest
            ? t("biliInstallVersion", { version: result.latest })
            : t("biliInstallAction");

  const hostSuffix = host?.label
    ? (locale.toLowerCase().startsWith("zh") ? `（${host.label}）` : ` (${host.label})`)
    : "";

  const errorText = result?.phase === "error"
    ? t(result.error ? ERROR_MESSAGE_KEYS[result.error] : "biliInstallErrorFallback")
    : null;

  const showSavedNotice = lastSwitch !== null && lastAttempt === "install";

  const statusToneColor = (() => {
    if (errorText || pendingManualSave || restoreError) return colors?.statusDanger;
    if (busyAction === "install" || busyAction === "save") return colors?.accent ?? colors?.foreground;
    if (result?.relation === "ahead") return colors?.statusWarning ?? colors?.foreground;
    if (result?.relation === "current" || showSavedNotice || restoredBinary) return colors?.statusSuccess ?? colors?.foreground;
    if (result?.relation === "available") return colors?.accent ?? colors?.foreground;
    return colors?.foregroundMuted;
  })();

  const statusText = (() => {
    if (busyAction === "install") {
      return result?.latest
        ? t("biliInstallProgressVersion", { version: result.latest })
        : t("biliInstallProgress");
    }
    if (busyAction === "save") return t("biliInstallSaving");
    if (errorText) return errorText;
    if (pendingManualSave) {
      if (pendingManualSave.reason === "save_failed") return t("biliInstallSaveFailed");
      if (pendingManualSave.reason === "conflict") return t("biliInstallSkippedConflict");
      if (pendingManualSave.reason === "dirty") return t("biliInstallSkippedDirty");
      return t("biliInstallSkippedExternal");
    }
    if (restoredBinary) return t("biliInstallRestored");
    if (showSavedNotice) {
      return lastSwitch.version
        ? t("biliInstallSaved", { version: lastSwitch.version })
        : t("biliInstallSavedGeneric");
    }
    if (!result) return null;
    if (result.relation === "ahead" && result.current && result.latest) {
      return t("biliInstallStatusAhead", { current: result.current, latest: result.latest });
    }
    if (result.relation === "current" && result.current) {
      return t("biliInstallStatusCurrent", { current: result.current });
    }
    if (result.relation === "available" && result.latest) {
      return result.current
        ? t("biliInstallStatusUpgrade", { current: result.current, latest: result.latest })
        : t("biliInstallStatusAvailable", { latest: result.latest });
    }
    if (result.latest) {
      return t("biliInstallStatusUnknownCustom", { latest: result.latest });
    }
    return t("biliInstallStatusUnknownNoLatest");
  })();

  const actionButton = (
    icon: string,
    label: string,
    onPress: () => void,
    disabled: boolean,
    primary = false,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        if (!disabled) onPress();
      }}
      style={({ pressed }) => [
        styles.button,
        compact && styles.buttonCompact,
        {
          borderColor: primary ? (colors?.accent ?? colors?.border) : colors?.border,
          backgroundColor: primary ? (colors?.accent ?? colors?.surface0) : colors?.surface0,
          opacity: disabled ? 0.45 : pressed ? 0.7 : 1,
        },
      ]}
    >
      <Icon
        name={icon}
        size={14}
        color={primary ? (colors?.accentForeground ?? colors?.foreground) : colors?.foreground}
      />
      <Text
        style={[
          styles.buttonText,
          {
            color: primary ? (colors?.accentForeground ?? colors?.foreground) : colors?.foreground,
            fontSize: fontSm + 1,
          },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );

  const showRollback = lastSwitch !== null
    && state.values.binary === lastSwitch.binary
    && lastSwitch.previousBinary !== lastSwitch.binary
    && !pendingManualSave;

  return (
    <SettingsSection title={t("biliInstallSection")}>
      <SettingsCard>
        <View style={[styles.panel, compact && styles.panelCompact]}>
          <View
            style={[
              styles.versions,
              compact && styles.versionsCompact,
              { borderColor: colors?.border, backgroundColor: colors?.surface0 },
            ]}
          >
            <View style={compact ? styles.versionItemCompact : styles.versionItemWide}>
              <Text style={[styles.metaLabel, { color: colors?.foregroundMuted, fontSize: fontSm }]}>
                {t("biliInstallConfigured")}
              </Text>
              <Text style={[styles.versionValue, { color: colors?.foreground, fontSize: fontBase }]}>
                {configuredLabel}
              </Text>
            </View>
            <View style={compact ? styles.versionItemCompact : styles.versionItemWide}>
              <Text style={[styles.metaLabel, { color: colors?.foregroundMuted, fontSize: fontSm }]}>
                {t("biliInstallLatest")}
              </Text>
              <Text style={[styles.versionValue, { color: colors?.foreground, fontSize: fontBase }]}>
                {latestLabel}
              </Text>
            </View>
          </View>

          {statusText && (
            <Text
              accessibilityRole={errorText || pendingManualSave ? "alert" : undefined}
              style={[styles.statusText, { color: statusToneColor, fontSize: fontSm }]}
            >
              {statusText}
            </Text>
          )}

          {pendingManualSave && (
            <View
              style={[
                styles.callout,
                { borderColor: colors?.border, backgroundColor: colors?.surface0 },
              ]}
            >
              <Text style={[styles.metaLabel, { color: colors?.foregroundMuted, fontSize: fontSm }]}>
                {t("biliInstallInstalledPath")}
              </Text>
              <Text selectable style={[styles.pathText, { color: colors?.foreground, fontSize: fontSm }]}>
                {pendingManualSave.binary}
              </Text>
              <Text style={[styles.metaLabel, { color: colors?.foregroundMuted, fontSize: fontSm }]}>
                {t("biliInstallPreviousKept")}
              </Text>
              <Text selectable style={[styles.pathText, { color: colors?.foreground, fontSize: fontSm }]}>
                {pendingManualSave.previousBinary}
              </Text>
              <View style={styles.actions}>
                {actionButton("RotateCw", t("reload"), () => void state.reload(), busy)}
              </View>
            </View>
          )}

          {!savedManaged ? (
            <Text style={[styles.note, { color: colors?.statusWarning ?? colors?.foregroundMuted, fontSize: fontSm }]}>
              {t("biliInstallSaveManagedFirst")}
            </Text>
          ) : dirty ? (
            <Text style={[styles.note, { color: colors?.statusWarning ?? colors?.foregroundMuted, fontSize: fontSm }]}>
              {t("biliInstallDirtyNotice")}
            </Text>
          ) : null}

          <View style={styles.actions}>
            {actionButton("RefreshCw", checkLabel, () => void controller.check(), checkDisabled)}
            {(canOfferInstall || busyAction === "install" || busyAction === "save") && actionButton(
              result?.current && result.relation === "available" ? "ArrowUpCircle" : "Download",
              installLabel,
              () => void controller.install(),
              installDisabled,
              true,
            )}
          </View>

          {showRollback && (
            <View
              style={[
                styles.callout,
                { borderColor: colors?.border, backgroundColor: colors?.surface0 },
              ]}
            >
              <Text style={[styles.metaLabel, { color: colors?.foregroundMuted, fontSize: fontSm }]}>
                {t("biliInstallPreviousKept")}
              </Text>
              <Text selectable style={[styles.pathText, { color: colors?.foreground, fontSize: fontSm }]}>
                {lastSwitch.previousBinary}
              </Text>
              {restoreError && (
                <Text accessibilityRole="alert" style={[styles.statusText, { color: colors?.statusDanger, fontSize: fontSm }]}>
                  {t("biliInstallRestoreError")}
                </Text>
              )}
              <View style={styles.actions}>
                {actionButton(
                  "Undo2",
                  busyAction === "restore" ? t("biliInstallRestoring") : t("biliInstallRestorePrevious"),
                  () => void controller.restorePrevious(),
                  busy || dirty || !savedManaged,
                )}
              </View>
            </View>
          )}

          <View style={styles.notes}>
            <Text style={[styles.note, { color: colors?.foregroundMuted, fontSize: fontSm }]}>
              {t("biliInstallSourceNote", { host: hostSuffix })}
            </Text>
            <Text style={[styles.note, { color: colors?.foregroundMuted, fontSize: fontSm }]}>
              {t("biliInstallSwitchNote")}
            </Text>
          </View>
        </View>

        <SettingsSwitch
          label={t("biliCheckUpdates")}
          hint={t("biliCheckUpdatesHint")}
          value={checkUpdates}
          onValueChange={onCheckUpdatesChange}
          disabled={state.saving}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

const styles = StyleSheet.create({
  panel: { width: "100%", padding: 16, gap: 10 },
  panelCompact: { padding: 12, gap: 8 },
  versions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  versionsCompact: { flexDirection: "column", gap: 6 },
  versionItemWide: { flexGrow: 1, flexBasis: 140, minWidth: 0, gap: 2 },
  versionItemCompact: { width: "100%", gap: 2 },
  metaLabel: { lineHeight: 16 },
  versionValue: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  statusText: { lineHeight: 18, fontWeight: "500" },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    minHeight: 34,
    borderRadius: 8,
    borderWidth: 1,
  },
  buttonCompact: { minHeight: 38 },
  buttonText: { fontWeight: "500" },
  callout: { width: "100%", borderWidth: 1, borderRadius: 10, padding: 10, gap: 6 },
  pathText: { lineHeight: 17, flexShrink: 1, fontVariant: ["tabular-nums"] },
  notes: { gap: 4 },
  note: { lineHeight: 17 },
});
