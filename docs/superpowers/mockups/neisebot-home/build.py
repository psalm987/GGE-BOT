import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import art

# name: (day, night)
T = {
 "sky1": ("#3FA9E6", "#0A1334"), "sky2": ("#A6DFF8", "#1E3A68"), "sky3": ("#FFF0C2", "#47788C"),
 "cloud": ("#FFFFFF", "#56718F"), "cloudD": ("#D5EBF5", "#435C79"),
 "hill1": ("#B4DC86", "#2C5B68"), "hill2": ("#8FC95B", "#21494F"), "hill3": ("#71B344", "#1A3D3F"), "hillline": ("#4C8A2C", "#0F2A30"),
 "path": ("#EBCF95", "#5F6E68"), "leaf": ("#4FA83C", "#23594B"), "leafD": ("#2F7D28", "#153E35"), "pine": ("#2F8A5B", "#1B4C49"),
 "stoneL": ("#F4EAD3", "#9DB1C3"), "stone": ("#DCCCA9", "#7489A0"), "mortar": ("#B9A47C", "#54697F"),
 "roof": ("#1D9A70", "#17695A"), "roofD": ("#0C6146", "#0B4038"), "banner": ("#D0263F", "#B0203A"), "troop": ("#2F74B5", "#2A5C92"),
 "window": ("#4A3444", "#FFCF5E"), "room": ("#6B4A3A", "#FFC75A"), "smoke": ("#E9E2D3", "#6C8094"),
 "line": ("#2B1A10", "#0B1220"), "shade": ("rgba(60,20,30,.24)", "rgba(10,14,50,.36)"), "hi": ("rgba(255,255,255,.42)", "rgba(255,255,255,.26)"),
 "ink": ("#3A1D0C", "#F7EBCB"), "ink2": ("#5A3820", "#C9D5DD"), "head": ("#8A1428", "#FFE2A0"), "link": ("#7A1023", "#FFD36A"),
 "paper1": ("#FBEFCF", "#1D3150"), "paper2": ("#EBCF95", "#132440"), "paperedge": ("#C08F4E", "#A87C36"),
 "mapland": ("#D9E0A2", "#24485A"), "mapground": ("#BFCB7C", "#1A3848"), "mapsea": ("#8CCBD6", "#12395E"), "mapmount": ("#D3B682", "#3C5876"), "mapink": ("#7A4E26", "#86A4BD"), "trail": ("#B03A2E", "#FFC75A"),
 "wood1": ("#A4662F", "#4A2F22"), "wood2": ("#7F4A1F", "#33201A"), "woodline": ("#5E3414", "#1F1310"),
 "hall1": ("#F3E2B8", "#10203A"), "hall2": ("#E4C98F", "#0A162A"), "hallline": ("#D2B374", "#1C3355"),
}
N = {"fire": (.25, .95)}
D = "1.1s cubic-bezier(.45,.05,.35,1)"
props = "".join(f'@property --{k}{{syntax:"<color>";inherits:true;initial-value:{v[0]}}}' for k, v in T.items()) + '@property --fire{syntax:"<number>";inherits:true;initial-value:.25}'
allv = {**T, **N}
tokens = (":root{" + "".join(f"--{k}:{v[0]};" for k, v in allv.items()) + "color-scheme:light;transition:" + ",".join(f"--{k} {D}" for k in allv) + "}"
          ":root[data-theme=dark]{" + "".join(f"--{k}:{v[1]};" for k, v in allv.items()) + "color-scheme:dark}")

def both(day, night, tag="span"):
    return f'<{tag} class="swap"><span class="d">{day}</span><span class="n">{night}</span></{tag}>'

posts = art.posts()
P4 = [("camp", "Event camps", "The Knight attacks Nomad, Samurai and Khan camps while the event is on.", "09:00", "22:00"),
      ("forge", "The forge", "The Smith builds siege tools and recruits troops, so the army never marches short.", "11:30", "00:30"),
      ("treasury", "The treasury", "The Steward claims the login bonus and sends the tax collector out.", "14:00", "03:00"),
      ("watch", "The watchtower", "The Scout moves your troops out before another player's attack lands.", "17:40", "05:20")]
P4[1] = ("forge", "The forge", "The Smith builds siege tools and recruits troops to keep both in stock.", "11:30", "00:30")
post_html = "".join(f'<li class="post {k}"><svg viewBox="0 -76 460 384" aria-hidden="true">{posts[k]}</svg><div class="tag"><h3>{h}</h3><b class="time">{both(d, n)}</b><p>{t}</p></div></li>' for k, h, t, d, n in P4)

def steps():
    s = [("steward", "Create your account", "Sign up with your email address and confirm it."), ("scout", "Add your game account", "Your game password is stored encrypted, and only the bot can open it."), ("knight", "Pick the jobs and press Start", "Your bot signs in and gets to work. You can close the browser.")]
    return "".join(f'<li><span class="medal"><svg viewBox="0 0 244 210" aria-hidden="true"><use href="#{c}" x="4" y="18" width="236" height="300"/></svg></span><h3>{i+1}. {h}</h3><p>{p}</p></li>' for i, (c, h, p) in enumerate(s))

FAQ = [("Can my game account get banned?", "Yes. Goodgame Empire's rules don't allow bots, and the game can ban an account that uses one. We can't lift a ban, so don't risk an account you can't afford to lose."),
 ("What does it cost?", "Nothing right now. Paid plans aren't on sale yet, and until they are you can run one bot for free."),
 ("Does my computer have to stay on?", "No. The bot runs on our servers. Close the browser and it keeps going."),
 ("Can I see what it did?", "Yes. Every move goes into your logs, and you can open them from any browser."),
 ("Is NeiseBot made by Goodgame Studios?", "No. NeiseBot is an independent product by Neise Solution, with no link to Goodgame Studios.")]
faq = "".join(f"<details{' open' if i == 0 else ''}><summary>{q}</summary><p>{a}</p></details>" for i, (q, a) in enumerate(FAQ))

html = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "page.html")).read()
for k, v in {"PROPS": props, "TOKENS": tokens, "DEFS": art.defs(), "HERO": art.hero(), "MAP": art.map_svg(), "POSTS": post_html, "STEPS": steps(), "FAQ": faq, "CANDLE": art.candle(), "COINS": art.coins(),
             "H1": both("Go live your day.", "Sleep well."), "LEAD": both("NeiseBot plays Goodgame Empire while you work, study or see friends. It sends the attacks, stocks the tools and does the daily chores.", "NeiseBot plays Goodgame Empire through the night. It sends the attacks, stocks the tools and does the daily chores until you wake up."),
             "MAPH": both("A day at the castle", "A night at the castle"), "MAPP": both("An example day. You choose which jobs run and when.", "An example night. You choose which jobs run and when."),
             "END": both("The gates are open", "The torches are lit")}.items():
    html = html.replace("{{" + k + "}}", v)
assert "{{" not in html, html[html.index("{{"):][:60]
open(sys.argv[1], "w").write(html)
print(len(html)//1024, "KB")
