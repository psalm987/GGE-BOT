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
