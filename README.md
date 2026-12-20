# Conti in Comune — versione web sincronizzata

App tipo Splitwise, gratuita, in italiano, senza account e senza opzioni a
pagamento. Si apre dal browser su **Android e iPhone**, si aggiunge alla
schermata home come un'app, e i gruppi si sincronizzano tra telefoni tramite
un **codice invito**.

- Pagina pubblicata gratis su **GitHub Pages**.
- Dati condivisi su **Supabase** (piano gratuito).
- Finché Supabase non è configurato, l'app funziona in **modalità locale**
  (dati solo su quel telefono, come l'APK): puoi provarla subito.

## Cosa sa fare

Gruppi e persone, spese con descrizione/importo/chi ha pagato/data/
partecipanti, divisione in parti uguali o a quote personalizzate, saldi,
rimborsi minimi per pareggiare, "segna come pagato", pagamenti manuali,
storico, modifica/elimina spesa, condivisione del riepilogo e dell'invito.
A ogni spesa puoi **allegare la foto dello scontrino** (fotocamera o
galleria): viene ridimensionata sul telefono, mostrata come miniatura nello
storico e ingrandibile con un tocco. Nei gruppi condivisi lo scontrino
sta su Supabase Storage (bucket `scontrini`) ed è visibile a chi ha il
codice invito; in modalità locale resta solo su quel telefono.

Quando alleghi lo scontrino, l'app prova a **leggere importo totale e
data** direttamente sul telefono (OCR gratuito, Tesseract.js caricato
solo al bisogno: la prima lettura richiede internet) e li propone già
compilati. Controllali sempre prima di salvare: su scontrini sbiaditi,
stropicciati o fotografati male la lettura può sbagliare o fallire, e in
quel caso inserisci importo e data a mano. Se avevi già compilato i
campi, l'app chiede conferma prima di sostituirli. Se lo scontrino è
fotografato di lato o capovolto, l'app prova da sola i vari orientamenti
e sceglie la lettura migliore; la lettura può quindi richiedere qualche
secondo in più. Per l'importo riconosce anche formati come 3.55,
3 55 o 355 e usa l'importo ripetuto (totale/contante/pagato); se non è
sicura, propone comunque l'importo più plausibile da controllare.

L'aggiornamento tra telefoni è automatico: l'app ricontrolla i gruppi ogni
20 secondi quando è aperta, quando torna in primo piano e con il pulsante
**Aggiorna ora**.

Anche le nuove versioni dell'app arrivano da sole a chi la usa dal link,
senza reinstallare nulla: alla riapertura l'app scarica i file aggiornati.
Se l'app resta aperta a lungo (per esempio dalla schermata home), quando
torna in primo piano controlla se c'è una versione nuova e mostra in basso
**«Nuova versione disponibile — tocca per aggiornare»**: toccando si
ricarica con la versione nuova. Non si ricarica mai da sola, così una
spesa in inserimento non si perde. Gruppi e spese stanno su Supabase,
quindi gli aggiornamenti non fanno perdere dati.

Quando l'app si aggiorna o si riapre e nel frattempo altri membri hanno
aggiunto spese o rimborsi, compare un avviso **«2 nuove spese»** con
pulsante **Vedi** per il dettaglio (chi, descrizione, importo) e **✕** per
chiuderlo. L'app ricorda su quel telefono cosa hai già visto, gruppo per
gruppo, e non segnala le spese inserite da quel telefono. Non sono
notifiche push: l'avviso compare solo aprendo o aggiornando l'app.

---

## Passo 1 — Creare il database gratuito su Supabase (una volta sola)

1. Vai su <https://supabase.com>, crea un account gratuito (puoi usare
   l'accesso con GitHub).
2. Premi **New project**, dai un nome (es. `conti-in-comune`), scegli una
   password del database e la regione più vicina (es. EU West). Aspetta che
   il progetto sia pronto.
3. Nel menu a sinistra apri **SQL Editor**, premi **New query**.
4. Apri il file **`supabase-setup.sql`** di questa cartella, copia **tutto**
   il contenuto, incollalo nell'editor e premi **Run**.
   Deve finire senza errori. (Puoi rieseguirlo quando vuoi: non cancella i
   dati esistenti.) Questo crea anche il bucket Storage **`scontrini`**
   per le foto degli scontrini: non devi crearlo a mano. Se avevi già
   eseguito una versione precedente del file, rieseguilo: aggiunge solo
   il campo scontrino e il bucket, senza toccare i dati.
5. Nel menu apri **Project Settings → API** e copia due valori:
   - **Project URL** (tipo `https://abcdefghijklm.supabase.co`)
   - **anon public** key (una lunga stringa che inizia con `eyJ...`)
6. Apri il file **`config.js`** e incolla i due valori:

   ```js
   window.CIC_CONFIG = {
     SUPABASE_URL: "https://abcdefghijklm.supabase.co",
     SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...."
   };
   ```

> ⚠️ La **anon key** può stare nel codice pubblico: è fatta apposta.
> Non incollare **mai** la chiave **service_role** in `config.js` o su
> GitHub: quella è segreta e bypassa ogni protezione.

## Passo 2 — Pubblicare la pagina su GitHub Pages

1. Su <https://github.com> crea un nuovo repository, es.
   **`conti-in-comune`** (pubblico: GitHub Pages gratuito richiede repo
   pubblico, salvo piani a pagamento).
2. Carica **tutti i file di questa cartella** nel repository, mantenendo la
   struttura (compresa la cartella `icons/` e il file `.nojekyll`):
   - dal sito: **Add file → Upload files**, trascina i file, poi
     **Commit changes**;
   - oppure da terminale:
     ```bash
     git init
     git add .
     git commit -m "Conti in Comune web"
     git branch -M main
     git remote add origin https://github.com/TUO-USERNAME/conti-in-comune.git
     git push -u origin main
     ```
3. Nel repository vai in **Settings → Pages**:
   - **Source**: *Deploy from a branch*
   - **Branch**: `main`, cartella `/ (root)` → **Save**.
4. Dopo un minuto la pagina è online all'indirizzo:
   `https://TUO-USERNAME.github.io/conti-in-comune/`

Ogni volta che modifichi un file (es. `config.js`) e fai commit, GitHub
Pages ripubblica da solo entro un minuto circa.

## Passo 3 — Aprire l'app sui telefoni e aggiungerla alla home

Apri il link `https://TUO-USERNAME.github.io/conti-in-comune/` sul telefono.

- **Android (Chrome):** menu ⋮ → **Aggiungi a schermata Home** (o
  **Installa app** se compare). L'icona si comporterà come un'app.
- **iPhone (Safari):** pulsante **Condividi** → **Aggiungi alla schermata
  Home** → **Aggiungi**.

Se in alto vedi la fascia gialla "Modalità locale", Supabase non è ancora
configurato: ricontrolla il Passo 1 (valori in `config.js` e file ricaricato
su GitHub). Se vedi "Sincronizzazione attiva", sei a posto.

## Passo 4 — Creare un gruppo e condividere il codice invito

1. Tocca **+ Gruppo**, scrivi nome e persone, crea il gruppo.
2. L'app mostra il **codice invito** (8 caratteri, es. `K7M2QX4P`), anche
   nella scheda **Gruppo** del gruppo stesso.
3. Tocca **Condividi invito** e mandalo agli altri (WhatsApp, mail…):
   contiene il link con il codice già dentro.
4. Chi lo riceve apre il link sul suo telefono, Android o iPhone, e entra
   subito nel gruppo; oppure apre l'app e tocca **Entra con un codice
   invito** scrivendo il codice a mano.
5. Da quel momento spese, saldi e rimborsi sono gli stessi su tutti i
   telefoni collegati.

Per uscire da un gruppo solo sul tuo telefono: scheda **Gruppo → Esci dal
gruppo su questo telefono** (per rientrare serve di nuovo il codice).
**Elimina gruppo per tutti** invece cancella il gruppo e le spese ovunque.

---

## Sicurezza: cosa significa "codice invito"

Non ci sono account personali: **il codice invito è la chiave del gruppo**.
Chi lo conosce può vedere e modificare spese e rimborsi di quel gruppo,
come se fosse uno dei partecipanti. Quindi:

- condividi il codice solo con le persone del gruppo;
- non pubblicarlo in chiaro in posti pubblici;
- se il codice finisce in mani sbagliate, crea un nuovo gruppo e sposta lì
  le persone (il vecchio codice non si può cambiare).

Le tabelle Supabase sono chiuse: con la anon key pubblica **non** si possono
leggere le tabelle né elencare i gruppi. L'app parla solo con funzioni che
richiedono il codice del gruppo. Resta il fatto che è un modello pensato per
gruppi di fiducia (famiglia, amici, viaggio), non per dati sensibili.

## Limiti da sapere

- **Serve internet per salvare** nei gruppi condivisi: senza connessione la
  spesa non viene salvata online e l'app te lo segnala; riprova quando torna
  la rete. La copia locale sul telefono resta consultabile offline.
- L'aggiornamento è ogni ~20 secondi/app in primo piano, non istantaneo al
  millisecondo.
- Se due persone modificano la **stessa spesa** nello stesso momento,
  vince l'ultima salvata.
- I gruppi creati in **modalità locale** (fascia gialla, badge "SOLO QUI")
  restano solo su quel telefono anche dopo la configurazione: per
  condividerli, ricreali come gruppi nuovi e reinserisci le spese, oppure
  usa "Condividi riepilogo" come copia di sicurezza.
- Gli scontrini occupano spazio: in modalità locale stanno nella memoria
  del browser del telefono (se si riempie, l'app salva la spesa senza foto
  e te lo segnala); nei gruppi condivisi stanno nello Storage gratuito
  Supabase (1 GB nel piano free: centinaia di scontrini ridimensionati).
- Piano gratuito Supabase: più che sufficiente per gruppi di persone.
  Nota: i progetti gratuiti Supabase vengono **messi in pausa dopo circa
  una settimana di inattività**; in quel caso riattiva il progetto dal
  pannello Supabase (pulsante *Restore*) e l'app riparte, dati inclusi.
- GitHub Pages gratuito richiede repository **pubblico**: il codice della
  pagina e la anon key sono visibili, ma i dati dei gruppi no (servono i
  codici invito).

## File

| File | A cosa serve |
|---|---|
| `index.html` | La pagina dell'app |
| `app.js` | Tutta la logica (gruppi, spese, saldi, sincronizzazione) |
| `config.js` | **Da compilare**: URL e anon key del tuo progetto Supabase |
| `push-config.js` | Chiave pubblica VAPID per le notifiche push |
| `supabase/functions/cic-push/index.ts` | Edge Function che invia le notifiche (da incollare in Supabase) |
| `supabase-setup.sql` | Da incollare in Supabase → SQL Editor (una volta sola) |
| `manifest.webmanifest`, `sw.js`, `icons/` | Installazione sulla schermata home |
| `.nojekyll` | Dice a GitHub Pages di pubblicare i file così come sono |
| `README.md` | Queste istruzioni |

## Valute estere e scontrini in altre lingue

- In ogni spesa puoi scegliere la valuta (EUR predefinita, più USD, GBP, CHF, JPY e le principali). L'app propone il tasso in euro alla data della spesa da fonti gratuite senza chiave (BCE via Frankfurter; per valute fuori dal paniere BCE, currency-api). Il tasso è sempre modificabile a mano: utile per usare il cambio applicato dalla carta. Se sei offline o il tasso non è disponibile, inseriscilo tu.
- In un gruppo in euro, saldi, divisioni e rimborsi restano in euro. Nell'elenco e nello storico vedi importo originale, tasso e controvalore. Per tenere invece tutto in valuta straniera vedi "Conti in valuta straniera" qui sotto.
- Lo scontrino può essere in inglese, tedesco, francese, spagnolo o portoghese: scegli la lingua nel modulo (predefinito italiano+inglese) e l'app prova a riconoscere totale, valuta e data, anche con formati come 1,234.56 o 1.234,56. Controlla sempre i valori proposti prima di salvare.
- **Aggiornamento database**: per salvare spese in valuta estera nei gruppi condivisi, riesegui `supabase-setup.sql` aggiornato in Supabase > SQL Editor (aggiunge le colonne valuta senza perdere dati). Finché non lo fai, le spese in euro continuano a salvarsi e quelle in valuta estera danno un avviso chiaro senza essere salvate.
- Limiti: i tassi gratuiti sono indicativi (BCE, giorni lavorativi; nei weekend/festivi vale l'ultimo disponibile) e possono differire dal cambio di carta/banca. L'OCR su scontrini sbiaditi o foto mosse può sbagliare importo o valuta.

## Addebita a

- Nel modulo spesa, in Divisione scegli **Addebita a** e seleziona una o più persone: l'intera spesa è a carico loro, ripartita in parti uguali solo tra i selezionati. Esempio: Tommaso paga, ma si addebita a Massimo; oppure in parti uguali solo tra Massimo e un altro.
- Chi ha pagato è escluso dalla divisione, salvo selezionarlo esplicitamente. Nello storico leggi "addebita a …" e i saldi si aggiornano di conseguenza.

## Conti in valuta straniera (qualsiasi valuta supportata)

- Alla creazione del gruppo, o dalla scheda **Gruppo** prima di inserire spese, imposta la **Valuta dei conti**: vale per **tutte le valute straniere supportate** (USD, CHF, GBP, JPY, ecc.), non solo i dollari. Qualsiasi valuta scelta resta la valuta di spese, saldi e rimborsi, senza conversione continua in euro.
- Una spesa in valuta diversa dai conti (es. euro in un gruppo in franchi) viene convertita nei conti con il tasso proposto e modificabile, come già avveniva al contrario nei gruppi in euro.
- Quando decidete di chiudere, nella scheda **Saldi** tocca **Converti saldo in euro / Chiudi in euro**: scegli data e tasso (proposto da BCE/currency-api, modificabile), vedi l'anteprima dei rimborsi in euro e confermi. Saldi, spese e rimborsi vengono ribasati in euro, il gruppo passa in euro e la conversione resta registrata nello storico con data e tasso. Gli importi originali delle spese non si perdono. Possibili differenze di 1 centesimo per arrotondamento.
- Con spese già inserite la valuta del gruppo non si cambia dall'impostazione: si usa la conversione del saldo, oppure si crea un nuovo gruppo nella valuta voluta.
- **Aggiornamento database**: per la divisione "Addebita a" riconosciuta su tutti i telefoni, valuta del gruppo e conversione nei gruppi condivisi, riesegui `supabase-setup.sql` aggiornato in Supabase > SQL Editor (rieseguibile, senza perdere dati). Finché non lo fai: le spese in euro continuano a salvarsi, una spesa "Addebita a" si salva con i saldi corretti ma potrebbe apparire come spesa divisa in parti uguali sugli altri telefoni, e valuta del gruppo/conversione danno un avviso chiaro senza modificare nulla.

## Notifiche push (avviso a app chiusa)

Quando un altro membro aggiunge una spesa o un rimborso, il telefono riceve
una notifica anche con l'app chiusa. Toccandola si apre il gruppo.

- Nell'app, scheda **Notifiche** (in home e nella scheda Gruppo): tocca
  **🔔 Attiva notifiche** e concedi il permesso. L'attivazione vale per i
  gruppi condivisi presenti su quel telefono; i gruppi in cui entri dopo
  vengono aggiunti automaticamente alla riapertura. **Disattiva notifiche**
  rimuove l'iscrizione di quel telefono.
- **Android**: funziona da Chrome; consigliato aggiungere l'app alla
  schermata Home.
- **iPhone**: serve iOS 16.4 o successivo e l'app **aggiunta alla schermata
  Home** (Condividi → Aggiungi alla schermata Home); poi attiva le
  notifiche aprendo l'app dall'icona. Dal browser Safari senza icona in
  Home le notifiche non sono disponibili.
- Chi inserisce la spesa non riceve la propria notifica; ogni spesa/rimborso
  genera una sola tornata di avvisi. Modifiche ed eliminazioni non avvisano.
- Se hai negato il permesso, riattivalo dalle impostazioni del browser
  (Notifiche / Impostazioni sito) e torna nell'app.

### Configurazione una tantum su Supabase (proprietario del progetto)

1. Riesegui `supabase-setup.sql` aggiornato in **SQL Editor** (crea le
   tabelle `cic_push_subscriptions` e `cic_push_sent` e le funzioni di
   iscrizione; rieseguibile senza perdere dati).
2. **Edge Functions → Deploy a new function**, nome **`cic-push`**: incolla
   tutto il file `supabase/functions/cic-push/index.ts` e fai Deploy.
   Lascia attiva la verifica JWT (l'app chiama con la anon key).
3. **Edge Functions → Secrets**: imposta `VAPID_PUBLIC_KEY`,
   `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` (`mailto:tua-email`). La coppia di
   chiavi si genera una volta sola: la chiave **pubblica** sta in
   `push-config.js` (può essere pubblica), la **privata** va solo in questi
   secret: mai su GitHub, mai in chat.
4. Prova reale: attiva le notifiche su due telefoni dello stesso gruppo,
   chiudi l'app su uno e aggiungi una spesa dall'altro.

Finché i passi 1–3 non sono fatti, l'app funziona come prima: l'attivazione
dà un avviso chiaro e nessuna spesa viene persa.
