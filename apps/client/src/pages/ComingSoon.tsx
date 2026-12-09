import { MessageOutlined } from "@ant-design/icons"
import { Alert, Button, Tag, Typography } from "antd"
import { useEffect, useMemo } from "react"
import { useTranslation } from "react-i18next"
import type { ModuleDef } from "@gge/contracts"
import { Icon, ParchmentCard } from "@gge/ui"
import { PluginSection } from "../components/PluginSection.tsx"
import { DOCS_CONTACT_URL } from "../links.ts"
import { startModule } from "../module-values.ts"
import type { Preview } from "../previews/fields.ts"
import { PREVIEWS } from "../previews/index.ts"
import "../previews/preview.css"
import "./module.css"

const ignore = () => undefined

/** A module that isn't built yet: what it will do, and where to ask for it. With a preview it also shows the settings it will have, switched off. */
export function ComingSoon({ module, intro = true }: { module: ModuleDef; /** Left out where the page already says what the module does. */ intro?: boolean }) {
    // The player app sits behind sign-in, but a page that only promises something shouldn't be indexed if that ever changes.
    useEffect(() => {
        const meta = document.createElement("meta")
        meta.name = "robots"
        meta.content = "noindex"
        document.head.append(meta)
        return () => meta.remove()
    }, [])
    const preview = PREVIEWS[module.id]
    return preview ? <PreviewPage module={module} preview={preview} intro={intro} /> : <PlainCard module={module} intro={intro} />
}

function PlainCard({ module, intro }: { module: ModuleDef; intro: boolean }) {
    const { t } = useTranslation("client")
    return (
        <ParchmentCard>
            <div style={{ display: "grid", justifyItems: "center", gap: 16, padding: "24px 8px", textAlign: "center", maxWidth: 560, margin: "0 auto" }}>
                <Icon icon={module.icon} size={96} />
                <Tag color="gold" style={{ marginInlineEnd: 0 }}>{t("module.soon.tag")}</Tag>
                {intro && <Typography.Paragraph style={{ margin: 0, fontSize: 16 }}>{t(`modules.${module.id}.description`)}</Typography.Paragraph>}
                <ContactButton />
            </div>
        </ParchmentCard>
    )
}

function ContactButton() {
    const { t } = useTranslation("client")
    return <Button type="primary" icon={<MessageOutlined />} href={DOCS_CONTACT_URL} target="_blank" rel="noopener noreferrer">{t("module.soon.contact")}</Button>
}

/** The disclaimer, then the module's settings with every control disabled and no account behind them, so nothing is read or saved. */
function PreviewPage({ module, preview, intro }: { module: ModuleDef; preview: Preview; intro: boolean }) {
    const { t } = useTranslation("client")
    const state = useMemo(() => startModule([preview]), [preview])
    return (
        <div className="gge-module gge-preview">
            {intro && <p className="gge-module-intro">{t(`modules.${module.id}.description`)}</p>}
            <Alert type="warning" showIcon title={t("module.soon.tag")} description={t("module.soon.preview")} action={<ContactButton />} />
            <ParchmentCard>
                <PluginSection entry={preview} state={state} disabled castles={[]} accountId={undefined} register={ignore} onOptions={ignore} />
            </ParchmentCard>
        </div>
    )
}
