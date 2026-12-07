import { Suspense, lazy } from "react";
import type { ClassKey } from "keycloakify/login";
import type { KcContext } from "./KcContext";
import { useI18n } from "./i18n";
import DefaultPage from "keycloakify/login/DefaultPage";
import Template from "./Template";
import "./main.css";
const UserProfileFormFields = lazy(() => import("keycloakify/login/UserProfileFormFields"));
const LoginConfigTotp = lazy(() => import("./pages/LoginConfigTotp"));

const doMakeUserConfirmPassword = true;

export default function KcPage(props: { kcContext: KcContext }) {
    const { kcContext } = props;

    const { i18n } = useI18n({ kcContext });

    return (
        <Suspense>
            {(() => {
                switch (kcContext.pageId) {
                    // two-step sign-in setup: our own layout
                    case "login-config-totp.ftl":
                        return <LoginConfigTotp kcContext={kcContext} i18n={i18n} classes={classes} Template={Template} doUseDefaultCss={false} />;
                    default:
                        return (
                            <DefaultPage
                                kcContext={kcContext}
                                i18n={i18n}
                                classes={classes}
                                Template={Template}
                                doUseDefaultCss={false} // our own look (Tailwind), no Keycloak default CSS
                                UserProfileFormFields={UserProfileFormFields}
                                doMakeUserConfirmPassword={doMakeUserConfirmPassword}
                            />
                        );
                }
            })()}
        </Suspense>
    );
}

// Keycloak's standard class names -> our Tailwind styles (used by every page)
const classes = {
    kcFormGroupClass: "mb-4",
    kcLabelWrapperClass: "mb-1",
    kcLabelClass: "block text-sm font-medium text-gray-700",
    kcInputWrapperClass: "",
    kcInputClass:
        "block w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-base outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-100 aria-[invalid=true]:border-red-500",
    kcInputErrorMessageClass: "mt-1 block text-sm text-red-600",
    kcInputGroup: "flex gap-2",
    kcFormPasswordVisibilityButtonClass: "shrink-0 rounded-lg border border-gray-300 px-3 text-sm text-gray-600 hover:bg-gray-50",
    kcFormPasswordVisibilityIconShow: "kc-pw-show",
    kcFormPasswordVisibilityIconHide: "kc-pw-hide",
    kcFormOptionsClass: "",
    kcFormOptionsWrapperClass: "text-sm",
    kcFormSettingClass: "mb-4 flex flex-wrap items-center justify-between gap-2 text-sm",
    kcFormButtonsClass: "mt-2 flex flex-col gap-2",
    kcButtonClass: "rounded-lg px-4 py-2.5 font-medium transition",
    kcButtonPrimaryClass: "bg-brand-800 text-white hover:bg-brand-900",
    kcButtonDefaultClass: "border border-gray-300 bg-white text-gray-700 hover:bg-gray-50",
    kcButtonBlockClass: "w-full",
    kcButtonLargeClass: ""
} satisfies { [key in ClassKey]?: string };
