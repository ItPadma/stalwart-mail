import type { PageProps } from "keycloakify/login/pages/PageProps";
import type { KcContext } from "../KcContext";
import type { I18n } from "../i18n";

// Two-step sign-in setup (Keycloak "Mobile Authenticator Setup"), in our own look:
// apps as a list (plus a computer option), QR code and links centred, short labels, full-width button.

type Props = PageProps<Extract<KcContext, { pageId: "login-config-totp.ftl" }>, I18n>;

const input =
    "block w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-base outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-100 aria-[invalid=true]:border-red-500";
const label = "mb-1 block text-sm font-medium text-gray-700";

export default function LoginConfigTotp(props: Props) {
    const { kcContext, i18n, doUseDefaultCss, Template, classes } = props;
    const { url, isAppInitiatedAction, totp, mode, messagesPerField } = kcContext;
    const { msg, msgStr, advancedMsg } = i18n;
    const manual = mode === "manual";
    const totpError = messagesPerField.existsError("totp");
    const labelError = messagesPerField.existsError("userLabel");

    return (
        <Template
            kcContext={kcContext}
            i18n={i18n}
            doUseDefaultCss={doUseDefaultCss}
            classes={classes}
            headerNode={msg("loginTotpTitle")}
            displayMessage={!messagesPerField.existsError("totp", "userLabel")}
        >
            <div className="space-y-4 text-sm text-gray-700">
                {/* 1. Which app */}
                <div>
                    <p className="mb-1">Install one of these apps:</p>
                    <ul className="list-disc space-y-0.5 pl-5">
                        {totp.supportedApplications.map(app => (
                            <li key={app}>{advancedMsg(app)} (phone)</li>
                        ))}
                        <li>"Authenticator" extension for Chrome or Edge (computer, no phone needed)</li>
                    </ul>
                </div>

                {/* 2. Scan the QR code, or type the key */}
                {manual ? (
                    <div className="space-y-2">
                        <p>Can't scan? Type this key into the app:</p>
                        <p className="break-all rounded-lg bg-gray-50 px-3 py-2 text-center font-mono text-base tracking-wider ring-1 ring-gray-200">
                            {totp.totpSecretEncoded}
                        </p>
                        <ul className="list-disc space-y-0.5 pl-5 text-xs text-gray-500">
                            <li>
                                Type: {totp.policy.type === "totp" ? "time-based" : "counter-based"}, {totp.policy.digits} digits
                                {totp.policy.type === "totp" ? `, every ${totp.policy.period} seconds` : ""}
                            </li>
                            <li>Algorithm: {String(totp.policy.algorithm).replace(/^Hmac/i, "")}</li>
                        </ul>
                        <p className="text-center">
                            <a href={totp.qrUrl}>Scan the QR code instead</a>
                        </p>
                    </div>
                ) : (
                    <div className="space-y-2">
                        <p>Open the app and scan this code:</p>
                        <img
                            className="mx-auto h-48 w-48"
                            src={`data:image/png;base64, ${totp.totpSecretQrCode}`}
                            alt="QR code for the authenticator app"
                        />
                        <p className="text-center">
                            <a href={totp.manualUrl}>{msg("loginTotpUnableToScan")}</a>
                        </p>
                    </div>
                )}

                <p>Then type the 6-digit code the app shows.</p>
            </div>

            <form action={url.loginAction} method="post" className="mt-4 space-y-4">
                <div>
                    <label htmlFor="totp" className={label}>
                        One-time code <span className="text-red-600">*</span>
                    </label>
                    <input
                        id="totp"
                        name="totp"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        autoFocus
                        className={`${input} text-center text-lg tracking-[0.4em]`}
                        aria-invalid={totpError}
                    />
                    {totpError && (
                        <span className="mt-1 block text-sm text-red-600" aria-live="polite">
                            {messagesPerField.get("totp")}
                        </span>
                    )}
                </div>

                <input type="hidden" name="totpSecret" value={totp.totpSecret} />
                {mode && <input type="hidden" name="mode" value={mode} />}

                <div>
                    <label htmlFor="userLabel" className={label}>
                        Device name
                    </label>
                    <input id="userLabel" name="userLabel" type="text" autoComplete="off" placeholder="e.g. My phone" className={input} aria-invalid={labelError} />
                    {labelError && (
                        <span className="mt-1 block text-sm text-red-600" aria-live="polite">
                            {messagesPerField.get("userLabel")}
                        </span>
                    )}
                </div>

                <label className="flex items-center gap-2 text-sm text-gray-700">
                    <input type="checkbox" name="logout-sessions" value="on" className="h-4 w-4 accent-brand-800" />
                    {msg("logoutOtherSessions")}
                </label>

                <div className="flex flex-col gap-2">
                    <input
                        type="submit"
                        value={msgStr("doSubmit")}
                        className="w-full cursor-pointer rounded-lg bg-brand-800 px-4 py-2.5 font-medium text-white transition hover:bg-brand-900"
                    />
                    {isAppInitiatedAction && (
                        <button
                            type="submit"
                            name="cancel-aia"
                            value="true"
                            className="w-full rounded-lg border border-gray-300 bg-white px-4 py-2.5 font-medium text-gray-700 hover:bg-gray-50"
                        >
                            {msg("doCancel")}
                        </button>
                    )}
                </div>
            </form>
        </Template>
    );
}
