# BaseRace setup (about 10 minutes, once)

## 1. Supabase (the live link between the two phones)
1. Go to supabase.com, sign in, and create a new project (free tier is plenty).
2. Open **SQL Editor > New query**, paste all of `supabase_setup.sql`, and click **Run**.
3. Open **Project Settings > API** and copy the **Project URL** and the **anon public** key.
4. Paste both into `config.js`.

## 2. Hosting (so any parent can open it)
1. Create a public GitHub repo named `baserace` and upload every file in this folder (keep the `icons` folder).
2. In the repo: **Settings > Pages > Source: Deploy from a branch > main / root**.
3. A minute later the app is at `https://<your-github-name>.github.io/baserace/`.

## 3. Install on the S26 Ultra
Open that link in Chrome, tap **⋮ > Add to Home screen > Install**. It then opens full screen like a normal app.

## Running a race
- **Home plate parent:** New race, enter both team names and players (one per line, in running order), Create race. Tap **Send link** and text it to the other parent.
- **2nd base parent:** opens the link. It drops them straight into the 2nd base judge spot. (Or tap Join a race and type the 4-letter code.)
- Either parent taps **Start race**. Both phones count down 3-2-1 together.
- Each parent taps the big **SAFE** button the moment their team's runner touches their starting base. The next runner's clock starts automatically.
- First team with everyone around wins. Splits, averages and team totals show on both phones. **Undo** fixes a mistaken tap.
- **Rematch** keeps the same teams, optionally swapping which team starts at home.
- **☰ > Download splits (CSV)** saves every heat. Finished races are also saved in the `baserace_results` table in Supabase.

## Updating the app later
Bump `VERSION` in `sw.js` whenever files change so phones pick up the new version.
