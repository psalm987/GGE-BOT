export {}

const root = document.documentElement
const toggle = document.querySelector<HTMLButtonElement>(".sky")!
const calm = matchMedia("(prefers-reduced-motion: reduce)")

const show = () => toggle.setAttribute("aria-checked", String(root.dataset.theme === "dark"))

function flip() {
    root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark"
    try {
        localStorage.setItem("neisebot.theme", root.dataset.theme)
    } catch {
        // Storage is blocked. The choice then lasts for this page.
    }
    show()
}

let dusk: ReturnType<typeof setTimeout>
toggle.addEventListener("click", () => {
    root.classList.remove("turning")
    void root.offsetWidth
    root.classList.add("turning")
    clearTimeout(dusk)
    dusk = setTimeout(() => root.classList.remove("turning"), 1500)
    // Without View Transitions the colours fade by themselves (tokens.css).
    if (!document.startViewTransition || calm.matches)
        return flip()
    const { x, width } = toggle.getBoundingClientRect()
    root.style.setProperty("--tx", `${x + width / 2}px`)
    root.classList.add("vt")
    void document.startViewTransition(flip).finished.finally(() => root.classList.remove("vt"))
})
show()
