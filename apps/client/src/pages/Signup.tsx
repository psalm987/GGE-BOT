import { MailOutlined, UserOutlined } from "@ant-design/icons"
import { useMutation } from "@tanstack/react-query"
import { Alert, Button, Checkbox, Form, Input } from "antd"
import { useState } from "react"
import { Trans, useTranslation } from "react-i18next"
import { Link, useNavigate } from "react-router"
import { LEGAL_VERSION } from "@gge/contracts"
import { AuthShell, messageOf } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { LegalLinks, TermsStatement } from "../components/Legal.tsx"
import { PasswordFields } from "../components/PasswordFields.tsx"
import { TURNSTILE_SITE_KEY, Turnstile } from "../components/Turnstile.tsx"

export function Signup() {
    const navigate = useNavigate()
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const [form] = Form.useForm()
    // A token works once, so every failed attempt remounts the widget for a fresh one.
    const [captchaRound, setCaptchaRound] = useState(0)
    const signup = useMutation(orpc.auth.signup.mutationOptions({
        onError: () => {
            form.setFieldValue("turnstileToken", undefined)
            setCaptchaRound(round => round + 1)
        },
        onSuccess: user => {
            queryClient.setQueryData(orpc.auth.me.queryKey(), user)
            navigate("/", { replace: true })
        },
    }))
    return (
        <AuthShell title={t("signup.title")} subtitle={t("signup.subtitle")} wide
            footer={<div style={{ color: "var(--gge-muted)", display: "flex", flexDirection: "column", gap: 8 }}>
                <span><Trans t={t} i18nKey="signup.enlisted" components={{ login: <Link to="/login" /> }} /></span>
                <LegalLinks />
            </div>}>
            {signup.error && <Alert type="error" showIcon title={messageOf(signup.error)} style={{ marginBottom: 16 }} role="alert" />}
            <Form form={form} layout="vertical" requiredMark={false}
                onFinish={({ username, email, password, turnstileToken }) => signup.mutate({ username, email, password, turnstileToken, termsVersion: LEGAL_VERSION })} disabled={signup.isPending}>
                <Form.Item label={tc("field.username")} name="username" extra={t("signup.usernameHint")}
                    rules={[{ required: true, message: t("signup.usernameRequired") }, { pattern: /^[A-Za-z0-9_.-]{3,32}$/, message: t("signup.usernamePattern") }]}>
                    <Input prefix={<UserOutlined />} autoComplete="username" size="large" autoFocus />
                </Form.Item>
                <Form.Item label={tc("field.email")} name="email" extra={t("signup.emailHint")}
                    rules={[{ required: true, type: "email", message: tc("validation.email") }]}>
                    <Input prefix={<MailOutlined />} type="email" autoComplete="email" size="large" />
                </Form.Item>
                <PasswordFields size="large" />
                <Form.Item name="terms" valuePropName="checked" extra={t("terms.english")}
                    rules={[{ validator: (_, agreed) => agreed ? Promise.resolve() : Promise.reject(new Error(t("terms.required"))) }]}>
                    <Checkbox><TermsStatement /></Checkbox>
                </Form.Item>
                {TURNSTILE_SITE_KEY && (
                    <Form.Item name="turnstileToken" rules={[{ required: true, message: t("signup.captchaRequired") }]}>
                        <Turnstile key={captchaRound} />
                    </Form.Item>
                )}
                <Button type="primary" htmlType="submit" block size="large" loading={signup.isPending} className="gge-press">{t("signup.submit")}</Button>
            </Form>
        </AuthShell>
    )
}
