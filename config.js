// ============================================================
// CONFIGURAZIONE SUPABASE — da compilare una sola volta
// ============================================================
// 1) Crea un progetto gratuito su https://supabase.com
// 2) Incolla il contenuto di supabase-setup.sql in
//    Supabase > SQL Editor e premi "Run".
// 3) In Supabase > Project Settings > API copia:
//    - "Project URL"  -> incollalo in SUPABASE_URL
//    - "anon public"  -> incollala in SUPABASE_ANON_KEY
// 4) Salva questo file e ricaricalo su GitHub.
//
// Finché i due valori qui sotto restano vuoti, l'app funziona
// in MODALITÀ LOCALE: dati solo su questo telefono, nessuna
// sincronizzazione (come l'APK). Appena li compili, i gruppi
// nuovi diventano condivisi tramite codice invito.
//
// La anon key è pensata per stare nel codice pubblico della
// pagina: da sola NON permette di leggere i gruppi. Le tabelle
// sono chiuse (RLS senza policy per anon) e si accede solo
// tramite funzioni che richiedono il codice invito del gruppo.
// NON incollare mai qui la chiave "service_role": quella è
// segreta e non deve mai finire su GitHub.
// ============================================================
window.CIC_CONFIG = {
  SUPABASE_URL: "https://zjtxitdxlmkggrycccyg.supabase.co",       // es. "https://abcdefghijklm.supabase.co"
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpqdHhpdGR4bG1rZ2dyeWNjY3lnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc3NzY0MzMsImV4cCI6MjExMzM1MjQzM30.oAqxSUxMA7KgJz4AKaY2YYvETlBqfyowY0HBMILrumc"   // es. "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...."
};
