import { useEffect } from "react";
import { clsx } from "keycloakify/tools/clsx";
import { kcSanitize } from "keycloakify/lib/kcSanitize";
import type { TemplateProps } from "keycloakify/login/TemplateProps";
import { getKcClsx } from "keycloakify/login/lib/kcClsx";
import { useSetClassName } from "keycloakify/tools/useSetClassName";
import { useInitialize } from "keycloakify/login/Template.useInitialize";
import type { I18n } from "./i18n";
import type { KcContext } from "./KcContext";
import logoUrl from "./assets/logo.svg";

// Frame around every login page: brand background, white card, logo + company name.
// The company name is the realm's "Display name" in Keycloak (Realm settings > General).

const ALERT_STYLE: Record<string, string> = {
    success: "border-green-300 bg-green-50 text-green-800",
    warning: "border-amber-300 bg-amber-50 text-amber-900",
    error: "border-red-300 bg-red-50 text-red-800",
    info: "border-brand-200 bg-brand-50 text-brand-900"
};

// Public pages in the mail app (Forgot password, Terms): MAIL_WEB_URL (set on the Keycloak container
// from infra/.env), else mail.<same domain as this login page>
function webAppUrl(path: string, webUrl?: string) {
    if (webUrl && /^https?:\/\//.test(webUrl)) return new URL(path, webUrl).toString();
    const host = window.location.hostname.replace(/^auth\./, "mail.");
    return `${window.location.protocol}//${host}${path}`;
}

export default function Template(props: TemplateProps<KcContext, I18n>) {
    const {
        displayInfo = false,
        displayMessage = true,
        displayRequiredFields = false,
        headerNode,
        socialProvidersNode = null,
        infoNode = null,
        documentTitle,
        kcContext,
        i18n,
        doUseDefaultCss,
        classes,
        children
    } = props;

    const { kcClsx } = getKcClsx({ doUseDefaultCss, classes });
    const { msg, msgStr, currentLanguage, enabledLanguages } = i18n;
    const { realm, auth, url, message, isAppInitiatedAction } = kcContext;
    const companyName = realm.displayName || realm.name;

    useEffect(() => {
        document.title = documentTitle ?? msgStr("loginTitle", companyName);
    }, []);

    useSetClassName({ qualifiedName: "html", className: "h-full" });
    useSetClassName({ qualifiedName: "body", className: "min-h-full bg-brand-800 text-gray-900 antialiased" });

    const { isReadyToRender } = useInitialize({ kcContext, doUseDefaultCss });
    if (!isReadyToRender) return null;

    const showUsername = auth !== undefined && auth.showUsername && !auth.showResetCredentials;

    return (
        <div className="flex min-h-dvh flex-col items-center justify-center px-4 py-8">
            {/* Logo + company name */}
            <div className="mb-6 flex flex-col items-center gap-3 text-white">
                <img src={logoUrl} alt="" className="h-16 w-16 rounded-2xl bg-white p-1 shadow-lg" />
                <div className="text-center text-xl font-semibold">{companyName}</div>
            </div>

            {/* Card */}
            <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl sm:p-8">
                <header className="mb-5">
                    {enabledLanguages.length > 1 && (
                        <div className="mb-3 flex justify-end">
                            <select
                                aria-label={msgStr("languages")}
                                className="rounded-lg border border-gray-300 bg-white px-2 py-1 text-sm"
                                value={currentLanguage.languageTag}
                                onChange={e => {
                                    const target = enabledLanguages.find(l => l.languageTag === e.target.value);
                                    if (target) window.location.href = target.href;
                                }}
                            >
                                {enabledLanguages.map(({ languageTag, label }) => (
                                    <option key={languageTag} value={languageTag}>
                                        {label}
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}

                    {showUsername ? (
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
                            <span className="truncate font-medium">{auth.attemptedUsername}</span>
                            <a
                                href={url.loginRestartFlowUrl}
                                className="shrink-0 text-sm text-brand-800 hover:underline"
                                title={msgStr("restartLoginTooltip")}
                            >
                                {msg("restartLoginTooltip")}
                            </a>
                        </div>
                    ) : (
                        <h1 id="kc-page-title" className="text-center text-2xl font-semibold text-gray-900">
                            {headerNode}
                        </h1>
                    )}

                    {displayRequiredFields && (
                        <p className="mt-2 text-sm text-gray-500">
                            <span className="text-red-600">*</span> {msg("requiredFields")}
                        </p>
                    )}
                </header>

                <div id="kc-content">
                    {/* App-initiated actions should not see warning messages about the need to complete the action during login. */}
                    {displayMessage && message !== undefined && (message.type !== "warning" || !isAppInitiatedAction) && (
                        <div className={clsx("mb-4 rounded-lg border px-3 py-2 text-sm", ALERT_STYLE[message.type] ?? ALERT_STYLE.info)}>
                            <span dangerouslySetInnerHTML={{ __html: kcSanitize(message.summary) }} />
                        </div>
                    )}

                    {children}

                    {/* Our own "Forgot password?" (the reset link goes to the person's recovery email, not the work
                        mailbox they can't open). The web app lives at mail.<domain>, the login page at auth.<domain>. */}
                    {kcContext.pageId === "login.ftl" && (
                        <div className="mt-4 space-y-2 text-center">
                            <p className="text-sm">
                                <a href={webAppUrl("/forgot-password", (kcContext.properties as Record<string, string | undefined>).MAIL_WEB_URL)}>
                                    Forgot password?
                                </a>
                            </p>
                            <p className="text-xs text-gray-500">
                                By continuing, you agree to our{" "}
                                <a
                                    href={webAppUrl("/terms", (kcContext.properties as Record<string, string | undefined>).MAIL_WEB_URL)}
                                    className="text-brand-800 hover:underline"
                                >
                                    Terms &amp; Conditions
                                </a>
                                .
                            </p>
                        </div>
                    )}

                    {auth !== undefined && auth.showTryAnotherWayLink && (
                        <form id="kc-select-try-another-way-form" action={url.loginAction} method="post" className="mt-4 text-center">
                            <input type="hidden" name="tryAnotherWay" value="on" />
                            <a
                                href="#"
                                id="try-another-way"
                                className="text-sm text-brand-800 hover:underline"
                                onClick={event => {
                                    document.forms["kc-select-try-another-way-form" as never].requestSubmit();
                                    event.preventDefault();
                                    return false;
                                }}
                            >
                                {msg("doTryAnotherWay")}
                            </a>
                        </form>
                    )}

                    {socialProvidersNode}

                    {displayInfo && (
                        <div id="kc-info" className={clsx("mt-6 border-t pt-4 text-center text-sm text-gray-600", kcClsx("kcSignUpClass"))}>
                            {infoNode}
                        </div>
                    )}
                </div>
            </div>

            <p className="mt-6 text-center text-xs text-brand-100">© {new Date().getFullYear()} {companyName}</p>
        </div>
    );
}
