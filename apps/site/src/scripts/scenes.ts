export {}

const calm = matchMedia("(prefers-reduced-motion: reduce)")

// Scenes off screen hold still.
const seen = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) target.classList.toggle("away", !isIntersecting)
}, { rootMargin: "120px" })
for (const section of document.querySelectorAll("section")) seen.observe(section)

// The hills shift a little under the pointer.
const hero = document.querySelector<HTMLElement>(".hero")!
const layers = hero.querySelectorAll<SVGElement>("[data-depth]")
let frame = 0
hero.addEventListener("pointermove", ({ pointerType, clientX }) => {
    if (pointerType !== "mouse" || calm.matches || frame) return
    frame = requestAnimationFrame(() => {
        frame = 0
        const x = clientX / innerWidth - 0.5
        for (const layer of layers) layer.setAttribute("transform", `translate(${(-x * Number(layer.dataset.depth) * 2).toFixed(1)} 0)`)
    })
})

// Everyone blinks in their own time, and now and then twice in a row.
const wait = (ms: number) => new Promise(done => setTimeout(done, ms))
async function blink(who: SVGElement) {
    for (;;) {
        await wait(2000 + Math.random() * 5000)
        if (calm.matches || document.hidden || who.closest(".away")) continue
        for (let times = Math.random() < 0.2 ? 2 : 1; times > 0; times--) {
            who.style.setProperty("--lids", "0.16")
            who.style.setProperty("--eye", "var(--line)")
            await wait(130)
            who.style.removeProperty("--lids")
            who.style.removeProperty("--eye")
            await wait(130)
        }
    }
}
const people = ["steward", "knight", "scout", "smith", "soldier"].map(name => `use[href="#${name}"]`)
for (const who of document.querySelectorAll<SVGElement>([...people, ".hero .eyes"].join())) void blink(who)
