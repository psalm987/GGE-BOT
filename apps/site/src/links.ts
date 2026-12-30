const at = (origin: string, path: string) => new URL(path, origin).href

const CLIENT = import.meta.env.PUBLIC_CLIENT_URL
const DOCS = import.meta.env.PUBLIC_DOCS_URL

export const LINKS = {
    signup: at(CLIENT, "/signup"),
    login: at(CLIENT, "/login"),
    docs: at(DOCS, "/"),
    contact: at(DOCS, "/contact/"),
}
