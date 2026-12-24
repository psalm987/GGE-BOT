import { DownloadOutlined, UploadOutlined } from "@ant-design/icons"
import { useMutation } from "@tanstack/react-query"
import { App, Button, Card, Typography, Upload } from "antd"
import { useTranslation } from "react-i18next"
import type { PluginCatalogEntry, PublicAccount } from "@gge/contracts"
import { messageOf } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { readSettingsFile, writeSettingsFile } from "../settings-file.ts"

/** Saves the account's module settings to a file, and loads such a file into this account after a question. */
export function SettingsFileCard({ account, catalog, unsaved, onLoaded }: { account: PublicAccount; catalog: PluginCatalogEntry[]; unsaved: boolean; onLoaded: () => void }) {
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const { message, modal } = App.useApp()
    const castles = account.status?.castles ?? []
    const save = useMutation(orpc.accounts.update.mutationOptions({
        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: orpc.accounts.list.key() })
            message.success(t("settingsFile.loaded", { name: account.name }))
            onLoaded()
        },
        onError: error => message.error(messageOf(error)),
    }))

    function download() {
        const url = URL.createObjectURL(new Blob([writeSettingsFile(account.plugins, catalog, castles)], { type: "application/json" }))
        const link = document.createElement("a")
        link.href = url
        link.download = `gge-command-settings-${new Date().toISOString().slice(0, 10)}.json`
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
    async function load(file: File) {
        const read = readSettingsFile(await file.text(), catalog, account.plugins, castles)
        if (!read?.modules.length)
            return void message.error(t("settingsFile.notOne"))
        modal.confirm({
            title: t("settingsFile.confirmTitle", { name: account.name }),
            content: (
                <>
                    <p>{t("settingsFile.confirmBody", { modules: read.modules.length, on: read.on.length })}</p>
                    {read.skippedRows > 0 && <p>{t("settingsFile.skippedRows", { rows: read.skippedRows })}</p>}
                </>
            ),
            okText: t("settingsFile.load"),
            cancelText: tc("action.cancel"),
            onOk: () => save.mutateAsync({ id: account.id, plugins: read.plugins }).catch(() => undefined),
        })
    }

    return (
        <Card className="gge-gilded" style={{ marginBottom: 16 }} title={<span className="gge-display">{t("settingsFile.title")}</span>}>
            <Typography.Paragraph>{t("settingsFile.body")}</Typography.Paragraph>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <Button icon={<DownloadOutlined />} onClick={download}>{t("settingsFile.save")}</Button>
                <Upload accept=".json,application/json" showUploadList={false} disabled={unsaved || save.isPending} beforeUpload={file => { void load(file); return false }}>
                    <Button icon={<UploadOutlined />} disabled={unsaved} loading={save.isPending}>{t("settingsFile.load")}</Button>
                </Upload>
            </div>
            {unsaved && <Typography.Paragraph type="secondary" style={{ margin: "12px 0 0" }}>{t("settingsFile.unsaved")}</Typography.Paragraph>}
        </Card>
    )
}
