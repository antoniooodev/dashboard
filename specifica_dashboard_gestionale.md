# Enterprise Management Platform

## Specifica funzionale e tecnica — Software gestionale proprietario

| Metadato | Valore |
|---|---|
| Versione | 1.0 — bozza di riferimento |
| Data | 2026-11-18 |
| Stato | Proposta progettuale da validare |
| Tipologia | Web application gestionale multiutente e multi-workspace |
| Destinatari | Owner, responsabili di prodotto, progettisti UI/UX, sviluppatori e responsabili della sicurezza |
| Nome del prodotto | Enterprise Management Platform (provvisorio) |

> Il documento consolida i requisiti espressi e le estensioni progettuali discusse. Le tecnologie, i ruoli aggiuntivi, le priorità, le metriche e le policy sono proposte, non decisioni già approvate. Il documento non attesta che il software sia stato implementato, verificato o certificato.

---

## Indice

1. [Visione e obiettivi](#1-visione-e-obiettivi)
2. [Modello organizzativo e multi-tenancy](#2-modello-organizzativo-e-multi-tenancy)
3. [Identità, ruoli e autorizzazioni](#3-identità-ruoli-e-autorizzazioni)
4. [Interfaccia e navigazione](#4-interfaccia-e-navigazione)
5. [Moduli funzionali](#5-moduli-funzionali)
6. [Password Vault](#6-password-vault)
7. [Admin Control Center](#7-admin-control-center)
8. [Owner Control Center](#8-owner-control-center)
9. [Workflow e integrazione dei moduli](#9-workflow-e-integrazione-dei-moduli)
10. [Architettura software](#10-architettura-software)
11. [Modello dati](#11-modello-dati)
12. [API e integrazioni](#12-api-e-integrazioni)
13. [Sicurezza e protezione dei dati](#13-sicurezza-e-protezione-dei-dati)
14. [Requisiti non funzionali](#14-requisiti-non-funzionali)
15. [Testing e criteri di accettazione](#15-testing-e-criteri-di-accettazione)
16. [Roadmap](#16-roadmap)
17. [Decisioni aperte e rischi](#17-decisioni-aperte-e-rischi)
18. [Riferimenti tecnici](#18-riferimenti-tecnici)

---

## 1. Visione e obiettivi

Realizzare un ambiente digitale proprietario che centralizzi produttività individuale, collaborazione aziendale, gestione dei progetti, comunicazione, controllo amministrativo, spese e sicurezza delle credenziali. La piattaforma deve poter essere utilizzata da più holding, società e progetti senza duplicare il codice applicativo.

### 1.1 Obiettivi principali

- Fornire un unico punto di accesso per strumenti e informazioni di lavoro.
- Consentire a ogni utente di disporre di un profilo, un ambiente personale e risorse condivise autorizzate.
- Supportare Notes in stile Notion, Tasks, Calendar, Meetings interni, Expenses, Projects e Storage.
- Integrare un Password Vault individuale, isolato anche rispetto agli amministratori.
- Fornire agli amministratori strumenti per gestire gli account, i team, le attività e lo spazio di archiviazione.
- Fornire all'Owner un pannello globale per configurare e amministrare più ambienti organizzativi.
- Conservare il controllo sul codice proprietario e, ove desiderato, sull'infrastruttura e sui dati.
- Consentire l'espansione modulare, minimizzando dipendenze e duplicazioni.

### 1.2 Convenzioni

I requisiti sono descritti con identificativi stabili, da riportare in ticket, test e documentazione tecnica.

| Priorità | Significato |
|---|---|
| P0 | Necessario per il rilascio iniziale (MVP) |
| P1 | Evoluzione successiva, inclusi moduli avanzati richiesti |
| P2 | Estensione futura da approvare |

**DEVE** indica un requisito vincolante per la fase assegnata, una volta approvata la specifica. **DOVREBBE** indica una scelta raccomandata. **PUÒ** indica una possibilità configurabile.

### 1.3 Perimetro

Il prodotto è inizialmente una web application responsive per uso interno. Non sono necessari nel MVP: applicazioni native, contabilità civilistica completa, pagamenti bancari, motore multimediale o crittografico sviluppato da zero, CRM completo, gestione paghe, intelligenza artificiale e microservizi generalizzati.

Il carattere proprietario riguarda codice, interfaccia, modello di dominio e configurazione, non l'obbligo di riscrivere protocolli, componenti o librerie già disponibili. Le licenze delle dipendenze devono essere verificate prima dell'adozione.

## 2. Modello organizzativo e multi-tenancy

### 2.1 Gerarchia logica

```mermaid
flowchart TD
    O[Owner Control Center] --> H1[Holding A]
    O --> H2[Holding B]
    O --> H3[Workspace indipendente]
    H1 --> W1[Workspace società 1]
    H1 --> W2[Workspace società 2]
    H2 --> W3[Workspace società 3]
    W1 --> T1[Team e dipartimenti]
    W1 --> P1[Progetti]
    W2 --> P2[Progetti]
    W3 --> T2[Team e progetti]
    W1 --> M1[Utenti e moduli autorizzati]
    W2 --> M2[Utenti e moduli autorizzati]
    W3 --> M3[Utenti e moduli autorizzati]
```

- **Piattaforma:** applicazione comune, infrastruttura, identità e configurazioni globali.
- **Holding:** raggruppamento amministrativo di uno o più workspace. Non determina automaticamente l'accesso ai dati sottostanti.
- **Workspace (tenant):** confine primario di isolamento - utenti, risorse, quote, configurazione, branding e ruoli locali.
- **Team/dipartimento:** raggruppamento organizzativo interno al workspace.
- **Progetto:** attività circoscritta con membri, scadenze, documenti e risorse. Se richiede isolamento completo, può essere configurato come workspace distinto.
- **Utente:** identità globale con membership distinte nei workspace; lo stesso account può assumere ruoli diversi in ambienti differenti.

### 2.2 Requisiti workspace

| ID | Priorità | Requisito |
|---|---|---|
| WS-01 | P0 | Creare, rinominare, configurare, sospendere, archiviare e riattivare workspace. |
| WS-02 | P0 | Collegare workspace a una holding opzionale. |
| WS-03 | P0 | Isolare risorse, file, query, cache, job, notifiche e ricerche per tenant. |
| WS-04 | P0 | Consentire cambio rapido del workspace, limitato alle membership attive. |
| WS-05 | P0 | Configurare ruoli, moduli, limiti e fuso orario del workspace. |
| WS-06 | P1 | Duplicare struttura, template, configurazione e moduli senza copiare dati personali, utenti, password o chiavi. |
| WS-07 | P1 | Consentire logo, colori, nome e dominio personalizzato (white label). |
| WS-08 | P1 | Supportare quote storage, limiti utenti e report consolidati autorizzati. |
| WS-09 | P1 | Esportare e ripristinare dati di un singolo tenant con controlli di integrità e accesso. |

### 2.3 Ciclo di vita del workspace

`draft → active → suspended / archived → pending_deletion → deleted`.

La sospensione limita l'accesso senza cancellare le risorse. L'archiviazione conserva dati secondo policy. L'eliminazione definitiva è differita, soggetta a conferma rafforzata, obblighi di conservazione e audit. Un ripristino non deve reintrodurre membership revocate o esporre dati di altri tenant.

## 3. Identità, ruoli e autorizzazioni

### 3.1 Identità e autenticazione

| ID | Priorità | Requisito |
|---|---|---|
| AUTH-01 | P0 | Login con email/username e password; account individuali, non condivisi. |
| AUTH-02 | P0 | Invito utente con token monouso, scadenza, verifica dell'identità e impostazione autonoma della password. |
| AUTH-03 | P0 | Recupero account mediante procedura verificata, con link monouso e scadenza; nessuna password trasmessa in chiaro. |
| AUTH-04 | P0 | MFA disponibile per tutti, obbligatoria per Owner e ruoli amministrativi. |
| AUTH-05 | P0 | Gestione sessioni: scadenza, logout, revoca, elenco dispositivi/sessioni e invalidazione dopo sospensione. |
| AUTH-06 | P0 | Profilo personale con nome, avatar, lingua, fuso orario e preferenze di notifica. |
| AUTH-07 | P0 | Rate limiting, protezione da enumerazione account, password compromesse e tentativi automatizzati. |
| AUTH-08 | P0 | Autenticazione rafforzata (step-up) per operazioni sensibili, incluse modifiche ruoli, esportazioni privilegiate e recuperi. |
| AUTH-09 | P1 | Supporto passkey/WebAuthn e Single Sign-On tramite OIDC o SAML ove necessario; preferenza per MFA resistente al phishing per ruoli privilegiati. |
| AUTH-10 | P1 | Account e identità di servizio distinti dagli account umani, con scopi e scadenze limitati. |

Stati account: `invited`, `active`, `suspended`, `disabled`, `pending_deletion`, `deleted`. Gli stati dell'identità globale e della singola membership devono essere distinti. Un Admin locale non può disattivare un account in altri workspace.

### 3.2 Ruoli

| Ruolo | Ambito | Responsabilità |
|---|---|---|
| Guest (P1) | Progetto/risorsa | Accesso esterno limitato e revocabile; nessun accesso implicito all'organizzazione. |
| User / Utente Base (P0) | Workspace | Operatività personale, accesso ai progetti assegnati, condivisione autorizzata, spese proprie, meeting e vault individuale. |
| Manager (P1) | Team/progetto | Coordinamento, assegnazione delle task, report del team ed eventuali approvazioni delegate. |
| Admin (P0) | Workspace | Gestione membership, profili e ruoli inferiori, team, configurazioni, storage e attività autorizzate. |
| Super Admin (P1) | Holding o insieme di workspace | Amministrazione delegata e gestione Admin entro gli ambiti assegnati. |
| Owner (P0) | Piattaforma | Governance globale, creazione workspace, amministrazione dei ruoli e configurazione infrastrutturale. |

Owner è un ruolo dell'applicazione, non equivale automaticamente a root del sistema operativo o amministratore del database. Gli operatori DevOps devono usare identità tecniche dedicate e credenziali separate.

### 3.3 Matrice autorizzativa iniziale

Legenda: **S** = consentito nel proprio perimetro; **D** = limitato, assegnato o delegato; **N** = negato per impostazione predefinita. Non si assume l'ereditarietà automatica dell'accesso ai contenuti privati.

| Operazione | Guest | User | Manager | Admin | Super Admin | Owner |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| Gestire proprio profilo | S | S | S | S | S | S |
| Notes, Calendar, Tasks | D | S | S | S | S | S |
| Partecipare a meeting autorizzati | S | S | S | S | S | S |
| Creare meeting | N | S | S | S | S | S |
| Creare/gestire progetti | N | D | D | S | D | D |
| Assegnare task ad altri utenti | N | D | D | S | D | D |
| Gestire spese proprie | N | S | S | S | S | S |
| Approvare spese altrui | N | D | D | D | D | D |
| Leggere documenti altrui privati senza condivisione | N | N | N | N | N | N |
| Storage personale e condiviso | D | S | S | S | S | S |
| Amministrare quote storage | N | N | N | S | D | S |
| Gestire membership User | N | N | N | S | D | S |
| Gestire membership Admin | N | N | N | N | D | S |
| Gestire ruoli globali | N | N | N | N | N | S |
| Creare/duplicare workspace | N | N | N | N | D | S |
| Consultare report globali | N | N | N | N | D | S |
| Accedere al proprio Password Vault | N* | S | S | S | S | S |
| Leggere/decifrare vault altrui | N | N | N | N | N | N |
| Forzare sblocco vault altrui | N | N | N | N | N | N |
| Configurare infrastruttura dalla console | N | N | N | N | D | S |

\* Si propone di non abilitare il vault ai Guest nella prima implementazione, salvo identità interne con altra membership abilitata.

### 3.4 Modello di autorizzazione

- **RBAC** per ruoli e permessi assegnati a livello di piattaforma, holding, workspace e progetto.
- **Controlli basati su risorsa e attributi (ABAC/ReBAC)** per proprietà, condivisione, appartenenza a team, stato, classificazione e contesto.
- Negazione predefinita; ogni operazione deve essere esplicitamente autorizzata dal backend. L'interfaccia non costituisce una barriera di sicurezza.
- Nessun amministratore può attribuire privilegi superiori al proprio ambito delegato, né auto-promuoversi.
- I permessi amministrativi non conferiscono automaticamente lettura dei contenuti personali. Gli accessi eccezionali a risorse aziendali, quando legittimi, devono essere separatamente autorizzati, limitati, registrati e riesaminati; non si applicano al vault personale.
- Supportare deleghe temporanee, data di scadenza, revoca e revisione periodica delle autorizzazioni.
- Riesaminare membership e policy a ogni richiesta sensibile; revoca effettiva anche su download, API, websocket, job e credenziali di servizio.

Esempi di permessi atomici: `tasks.create`, `tasks.assign`, `expenses.approve`, `members.invite`, `members.suspend`, `workspace.manage`, `audit.read`, `vault.self.read`, `vault.self.write`. Nel vault personale non esiste un permesso di decifratura assegnabile ad altri utenti.

## 4. Interfaccia e navigazione

### 4.1 Layout proposto

Interfaccia web desktop-first, adattabile a tablet e smartphone, con tema chiaro/scuro e accessibilità da tastiera. Sidebar comprimibile, selettore workspace, ricerca globale, pulsante di creazione rapida, notifiche e menu account.

```text
ENTERPRISE MANAGEMENT PLATFORM
├── Workspace selector
├── Overview
├── My Work
│   ├── Notes
│   ├── Calendar
│   ├── Tasks
│   ├── Projects
│   └── Expenses
├── Collaboration
│   ├── Meetings
│   ├── Messages
│   └── Storage
├── Personal Security
│   ├── Password Vault
│   └── Security Center
├── Management [secondo permessi]
│   ├── Finance & Expenses
│   ├── Analytics
│   ├── Administration
│   └── Settings
└── Owner Control Center [accesso dedicato]
```

### 4.2 Regole UI/UX

- Pattern comuni: ricerca, filtri, ordinamento, paginazione, salvataggio, stato vuoto, errori espliciti e conferma per operazioni irreversibili.
- Dashboard personale personalizzabile con widget; ogni widget rispetta scope e autorizzazioni.
- Design system unico: tipografia, griglia, palette, componenti, focus visibile e messaggi di stato accessibili.
- Non mostrare nella UI segreti, token, hash, dati sensibili o identificativi tecnici senza necessità.
- Separare chiaramente area personale, workspace corrente e console globale per evitare operazioni nel tenant errato.
- Il Vault deve aprirsi in un contesto esplicitamente isolato, bloccato all'avvio e senza anteprime di segreti nella sidebar o nella ricerca globale.

## 5. Moduli funzionali

### 5.1 Overview (DASH)

Dashboard operativa personalizzata e diversa per ruolo.

| ID | Priorità | Requisito |
|---|---|---|
| DASH-01 | P0 | Visualizzare task in scadenza, eventi, meeting, progetti e notifiche dell'utente. |
| DASH-02 | P0 | Scorciatoie per nuova nota, task, evento, meeting e spesa. |
| DASH-03 | P0 | Mostrare KPI coerenti con ruolo e workspace, con link alle risorse autorizzate. |
| DASH-04 | P1 | Widget configurabili e salvataggio preferenze di layout. |
| DASH-05 | P1 | Report associati a team, progetti e intervallo temporale. |

### 5.2 Notes & Knowledge Base (NOTE)

Editor a blocchi proprietario nell'esperienza utente, integrato con librerie di editing consolidate. Supporto a note personali e documentazione condivisa.

| ID | Priorità | Requisito |
|---|---|---|
| NOTE-01 | P0 | Creare, modificare, duplicare, archiviare e ripristinare pagine e sottopagine. |
| NOTE-02 | P0 | Blocchi di testo, titoli, elenchi, checklist, citazioni, codice, tabelle semplici, link e allegati. |
| NOTE-03 | P0 | Visibilità privata, team, progetto, workspace o condivisione nominale. |
| NOTE-04 | P0 | Salvataggio automatico, versioni recuperabili e protezione da sovrascritture concorrenti. |
| NOTE-05 | P0 | Titoli, tag, preferiti, ordinamento, ricerca testuale autorizzata ed esportazione Markdown. |
| NOTE-06 | P1 | Commenti, menzioni, collegamenti tra pagine, template e collaborazione simultanea. |
| NOTE-07 | P1 | Import Markdown, esportazione PDF/HTML e cronologia comparabile. |
| NOTE-08 | P2 | Database relazionabili in stile Notion, viste dinamiche, formule, backlink e wiki evoluta. |

Dati minimi: titolo, contenuto a blocchi, autore, proprietario, workspace, parent, progetto opzionale, classificazione, ACL, versione, date e stato. Sanitizzare HTML e URL; impedire cicli in gerarchie di pagine. Conservare ACL anche nei link, nelle anteprime e negli allegati.

### 5.3 Calendar (CAL)

| ID | Priorità | Requisito |
|---|---|---|
| CAL-01 | P0 | Calendario personale, di progetto e aziendale; viste giornaliera, settimanale, mensile e agenda. |
| CAL-02 | P0 | Eventi con titolo, orario, fuso, partecipanti, descrizione, visibilità e promemoria. |
| CAL-03 | P0 | Gestione inviti, RSVP, modifica, cancellazione e notifica ai partecipanti. |
| CAL-04 | P0 | Integrazione con Tasks e Meetings tramite riferimenti univoci, senza duplicazione dei dati. |
| CAL-05 | P1 | Ricorrenze, eccezioni, disponibilità free/busy e gestione dei conflitti. |
| CAL-06 | P1 | Import/export ICS e sincronizzazione opzionale Google Calendar/Outlook con consenso e autorizzazioni dedicate. |
| CAL-07 | P1 | Gestione sale fisiche e risorse prenotabili. |

Salvare gli istanti in UTC e conservare il fuso IANA di origine. Gestire eventi all-day come date, non come istanti arbitrari; testare ora legale e serie ricorrenti. Gli eventi privati espongono al massimo disponibilità occupato/libero quando previsto dalla policy.

### 5.4 Tasks (TASK)

| ID | Priorità | Requisito |
|---|---|---|
| TASK-01 | P0 | Creare task personali, di team o progetto con titolo, descrizione, autore e assegnatari. |
| TASK-02 | P0 | Stati, priorità, data inizio/scadenza, tag, checklist, allegati e commenti. |
| TASK-03 | P0 | Viste lista, tabella e Kanban; filtri per assegnatario, stato, priorità e progetto. |
| TASK-04 | P0 | Assegnazione e riassegnazione autorizzate, notifiche e cronologia attività. |
| TASK-05 | P0 | Collegare task a note, eventi, meeting, documenti e progetti. |
| TASK-06 | P1 | Subtask gerarchiche, dipendenze, task ricorrenti e milestone. |
| TASK-07 | P1 | Timeline/Gantt, stime, ore lavorate e approvazione delle attività ove necessaria. |
| TASK-08 | P1 | Template di task e workflow configurabili. |

Stati iniziali: `backlog`, `todo`, `in_progress`, `in_review`, `done`, `cancelled`. Priorità: `low`, `medium`, `high`, `urgent`. Le transizioni devono rispettare policy; evitare dipendenze circolari. L'assegnazione di una task non concede accesso implicito ad altri documenti collegati.

### 5.5 Projects (PROJ)

| ID | Priorità | Requisito |
|---|---|---|
| PROJ-01 | P0 | Creare progetti con codice, nome, descrizione, responsabile, team, stato e date. |
| PROJ-02 | P0 | Gestire membership di progetto e visibilità interna. |
| PROJ-03 | P0 | Aggregare task, note, file, meeting e spese pertinenti. |
| PROJ-04 | P0 | Dashboard con avanzamento calcolato secondo regole documentate e attività recenti. |
| PROJ-05 | P1 | Milestone, budget, allocazione risorse, dipendenze e portfolio progetti. |
| PROJ-06 | P1 | Template, archiviazione, report ed esportazione del progetto. |

Stati: `planned`, `active`, `on_hold`, `completed`, `cancelled`, `archived`. La percentuale di avanzamento deve esplicitare la metrica utilizzata (es. task completate / task rilevanti); non equivale automaticamente alla percentuale di lavoro svolto.

### 5.6 Meetings (MEET)

Sistema di meeting proprietario nell'interfaccia e nel controllo delle sessioni, basato su un motore real-time consolidato, preferibilmente self-hosted.

| ID | Priorità | Requisito |
|---|---|---|
| MEET-01 | P0 | Creazione riunione con titolo, agenda, organizzatore, data, orario, durata, progetto e partecipanti. |
| MEET-02 | P0 | Inviti agli utenti autorizzati del workspace, RSVP, promemoria e collegamento al calendario. |
| MEET-03 | P0 | Sala audio/video interna, accesso mediante token di breve durata e identificazione dei partecipanti. Rilascio subordinato ai test multimediali e di sicurezza. |
| MEET-04 | P0 | Controllo microfono/camera, condivisione schermo, selezione dispositivi e gestione riconnessione. |
| MEET-05 | P0 | Moderazione host, ammissione/rimozione partecipanti, attesa e durata sessione controllata. |
| MEET-06 | P1 | Inviti esterni a scadenza, accesso Guest, chat, reazioni e sale permanenti. |
| MEET-07 | P1 | Verbale associato alla riunione, decisioni, link alle note e conversione in task. |
| MEET-08 | P1 | Registrazione e trascrizione opzionali, con policy, informativa, indicatore visibile e retention. |
| MEET-09 | P1 | Modalità E2EE per meeting che richiedono maggiore riservatezza; gestione sicura delle chiavi. |
| MEET-10 | P2 | Sottotitoli, trascrizioni multilingue, riepiloghi automatici e webinar. |

Flusso: `scheduled → live → ended`, oppure `cancelled`. Conservare separatamente meeting, inviti, sessioni, presenze e registrazioni autorizzate. Un evento calendar non rappresenta di per sé un'autorizzazione alla sala.

Proposta tecnica: WebRTC con LiveKit SFU e TURN, token generati dal backend e quote per stanza. Crittografia del trasporto non equivale a E2EE. In modalità E2EE, registrazione o trascrizione server-side non devono essere abilitate senza un endpoint esplicitamente autorizzato a decifrare e una policy appropriata. Nessuna registrazione automatica di default.

### 5.7 Finance & Expenses (FIN)

Gestione operativa delle spese, non sistema contabile/fiscale certificato.

| ID | Priorità | Requisito |
|---|---|---|
| FIN-01 | P0 | Inserire spesa propria con data, importo, valuta, categoria, descrizione e giustificativo opzionale/obbligatorio secondo policy. |
| FIN-02 | P0 | Assegnare spesa a progetto/centro di costo e inviare richiesta di rimborso. |
| FIN-03 | P0 | Workflow di approvazione/rifiuto con motivazione, cronologia e ruoli delegati. |
| FIN-04 | P0 | Elenco personale, filtri, totali, stato e report amministrativo autorizzato. |
| FIN-05 | P1 | Budget, centri di costo, categorie configurabili, limiti e approvazioni multilivello. |
| FIN-06 | P1 | Esportazione CSV/XLSX, report mensili e consolidamento tra società autorizzate. |
| FIN-07 | P1 | Spese ricorrenti, abbonamenti, riconciliazione manuale e tracciamento del rimborso. |
| FIN-08 | P2 | Integrazione con sistemi contabili, OCR ricevute e import bancari autorizzati. |

Stati: `draft → submitted → approved / rejected → reimbursed`, con annullamento o riapertura controllati. Separare richiedente e approvatore, vietando l'autoapprovazione come regola iniziale; eventuali eccezioni devono essere esplicite. Una spesa approvata non deve essere modificabile in silenzio: ogni variazione genera revisione e audit. Valori monetari rappresentati con decimali esatti o unità minime intere, mai floating point binari; sommare valute diverse solo con una conversione documentata.

### 5.8 Storage & Documents (FILE)

| ID | Priorità | Requisito |
|---|---|---|
| FILE-01 | P0 | Storage personale, di progetto e workspace; cartelle, file, metadati e download. |
| FILE-02 | P0 | Condivisione interna con ruoli di lettura/modifica; verifica a ogni operazione. |
| FILE-03 | P0 | Upload con limiti, validazione, scansione malware e quarantena. |
| FILE-04 | P0 | Quote per tenant, statistiche di consumo e avvisi al raggiungimento delle soglie. |
| FILE-05 | P0 | Cestino, recupero controllato, cancellazione e retention. |
| FILE-06 | P1 | Versionamento file, anteprime, link temporanei e condivisione esterna revocabile. |
| FILE-07 | P1 | Classificazione, politiche di conservazione e ricerca del contenuto indicizzabile. |

Usare object storage privato con identificativi non prevedibili, URL firmati a durata breve e verifica autorizzativa prima dell'emissione. La scadenza degli URL e il rischio di revoca ritardata devono essere considerati esplicitamente. I segreti del Password Vault non appartengono al normale Storage.

### 5.9 Messages & Communication (MSG)

P1: messaggi diretti, gruppi e canali, menzioni, allegati, reazioni, cronologia, notifiche e presenza opzionale. P2: thread avanzati, policy di retention per canale, ricerca evoluta e comunicazione esterna.

Requisiti: membership nei canali, ACL sui file, autenticazione degli eventi websocket, revoca alla perdita di accesso, moderazione, blocchi e protezione da spam. La presenza online non deve trasformarsi automaticamente in monitoraggio di produttività o presenza lavorativa.

### 5.10 Notifications (NOTIF)

P0: centro notifiche in-app con stato letto/non letto, link alla risorsa, preferenze e avvisi per scadenze, inviti, assegnazioni, modifiche, approvazioni e sicurezza account. P1: email, push, digest, quiet hours e reminder personalizzabili. Eventi idempotenti; non esporre informazioni riservate nell'oggetto di un'email o in una notifica non protetta.

### 5.11 Global Search (SEARCH)

P0: ricerca testuale su note, task, progetti e metadati file accessibili, filtri per tipo e workspace. P1: ricerca su contenuti file supportati, messaggi e meeting autorizzati. P2: ricerca semantica opzionale.

Ogni risultato e suggerimento deve rispettare ACL correnti; gestire rimozione/reindicizzazione dopo revoca e cancellazione. Il Password Vault è escluso dall'indice globale: la ricerca del vault è esclusivamente locale nel contesto sbloccato.

### 5.12 Analytics & Reporting (ANA)

P0: metriche operative di base, conteggio utenti attivi/invitati/sospesi, task, progetti e storage. P1: trend, budget, report per progetto, team, società e holding, esportazioni con filtri temporali. P2: report configurabili e BI.

I KPI devono indicare definizioni, periodo, unità e ultimo aggiornamento. I report tra workspace richiedono privilegi consolidati espliciti. Non creare punteggi individuali di produttività occulti; valutare finalità, proporzionalità e disciplina lavoristica prima di analizzare dati dei dipendenti.

### 5.13 Security Center (SEC)

P0: lista sessioni, abilitazione MFA, cambio password, eventi di sicurezza propri, revoca dispositivi e contatti di recupero verificati. P1: passkey, avvisi anomalie avanzati, gestione policy e report di sicurezza con metadati minimizzati. Il Security Center è distinto dal Password Vault: non conserva né mostra i segreti contenuti in quest'ultimo.

### 5.14 Moduli futuri (P2)

| Modulo | Funzionalità principali |
|---|---|
| HR | Organigramma, onboarding/offboarding, ferie, documentazione e presenze, con autorizzazioni dedicate. |
| CRM | Clienti, fornitori, contatti, opportunità, pipeline e attività. |
| Automations | Trigger, condizioni, azioni, regole schedulate, idempotenza, limiti, audit e approvazioni. |
| AI Assistant | Ricerca semantica, riepiloghi, supporto operativo e verbali; solo risorse autorizzate e nessun accesso al vault. |
| Integrations avanzate | Contabilità, webhooks e servizi esterni oltre alle integrazioni di base P1. |
| White Label avanzato | Estensioni di branding, configurazioni e template oltre alle funzionalità di base P1. |

Ogni modulo deve poter essere attivato o disattivato a livello di workspace senza alterare l'integrità dei dati o aggirare policy di conservazione.

## 6. Password Vault

### 6.1 Obiettivo e confini di sicurezza

Il Password Vault è un gestionale delle credenziali personali integrato nell'esperienza della piattaforma ma separato dal normale dominio applicativo. Ogni account interno abilitato dispone di una cassaforte individuale cifrata. Un utente con più membership utilizza lo stesso vault personale, non copiato a ogni cambio workspace. Il vault è associato all'identità globale, non a un tenant amministrabile da terzi; l'abilitazione e l'offboarding devono rispettare il modello di proprietà da approvare (vedi §17).

**Admin, Super Admin e Owner non devono possedere chiavi, endpoint o funzioni di recupero che consentano di decifrare il Personal Vault altrui.** L'autorizzazione applicativa e l'accesso crittografico sono barriere distinte. Un amministratore può sospendere l'account o l'uso del modulo nei limiti del proprio ruolo, non leggerne i segreti.

L'obiettivo di architettura zero-knowledge è impedire al server e agli amministratori passivi di decifrare il contenuto con i soli dati e le chiavi che detengono. Non è una garanzia assoluta contro un client compromesso, un'estensione malevola o chi controlla la distribuzione del software web e può modificarlo attivamente. Non usare tale denominazione come dichiarazione di sicurezza senza verifica del modello effettivo.

### 6.2 Requisiti funzionali

| ID | Priorità | Requisito |
|---|---|---|
| VAULT-01 | P0* | Provisioning della cassaforte individuale, inizialmente bloccata, con master password distinta dal login. |
| VAULT-02 | P0* | Creare, visualizzare, modificare, archiviare ed eliminare credenziali con decifratura esclusivamente lato client. |
| VAULT-03 | P0* | Gestire titolo, username/email, password, URL, note, campi personalizzati, cartelle, tag e preferiti. Campi e metadati descrittivi cifrati. |
| VAULT-04 | P0* | Mostrare segreti mascherati; rivelazione esplicita e copia consapevole con avviso sui rischi degli appunti. |
| VAULT-05 | P0* | Generatore crittograficamente sicuro di password e passphrase con parametri configurabili. |
| VAULT-06 | P0* | Ricerca e filtri solo in locale, quando il vault è sbloccato. |
| VAULT-07 | P0* | Cambio master password, recovery key individuale, ripristino controllato ed esportazione cifrata. |
| VAULT-08 | P0* | Blocco manuale e automatico, al logout e dopo inattività; chiusura delle sessioni di accesso al server revocate. |
| VAULT-09 | P0* | Sincronizzazione di record cifrati su dispositivi autorizzati, rilevamento conflitti, integrità e versionamento. |
| VAULT-10 | P0* | Secure Notes e archiviazione di chiavi API, SSH e codici di recupero per uso personale autorizzato. |
| VAULT-11 | P1 | Report locale su password riutilizzate/deboli; verifica credenziali compromesse tramite approccio privacy-preserving. |
| VAULT-12 | P1 | Import da formati supportati e altri password manager, elaborato localmente; gestione esplicita del rischio dei file in chiaro. |
| VAULT-13 | P1 | Cronologia password cifrata e cestino con retention configurata; possibilità di eliminazione definitiva. |
| VAULT-14 | P1 | Sblocco facilitato su dispositivi fidati tramite meccanismi di protezione delle chiavi verificati; MFA per autenticazione/sblocco secondo modello scelto. |
| VAULT-15 | P2 | Estensioni browser e app native, autofill limitato all'origine corretta del sito. |
| VAULT-16 | P2 | Corporate Vault con collezioni condivise, separato crittograficamente dal Personal Vault. |
| VAULT-17 | P2 | Eventuale archivio carte di pagamento senza CVV/CVC e documenti d'identità, solo dopo valutazione dei rischi e degli obblighi applicabili. |

\* Requisito fondamentale della prima versione completa del vault, da rilasciare solo dopo audit indipendente e superamento dei gate di sicurezza. Il resto del gestionale può essere rilasciato con il modulo disabilitato se tali condizioni non sono soddisfatte.

Non conservare seed phrase, credenziali di infrastruttura di produzione o segreti di identità di servizio nel Personal Vault come prassi aziendale. Per questi usi adottare un sistema professionale di secret management e credenziali a scadenza/rotazione. Il vault non è un servizio di firma o un HSM.

### 6.3 Interfaccia del Personal Vault

```text
Password Vault
├── All items
├── Favorites
├── Logins
├── Secure notes
├── API & SSH keys
├── Folders / Tags
├── Trash                       [P1]
├── Password Generator
├── Security Report              [P1]
├── Import / Export
├── Recovery & Settings
└── Lock Vault
```

Stati UI: `not_initialized`, `locked`, `unlocking`, `unlocked`, `syncing`, `conflict`, `error`. Il login alla dashboard non sblocca il vault. Nessuna anteprima segreti, clipboard implicita, telemetria di terze parti o integrazione AI. Nessun dato decifrato viene passato a notifiche, ricerca globale, editor Notes, log, crash report o servizi esterni.

### 6.4 Architettura crittografica proposta

```mermaid
flowchart TD
    A[Login alla piattaforma + MFA] --> B[Accesso autorizzato al vault cifrato]
    B --> C[Master password inserita localmente]
    C --> D[KDF Argon2id + sale e parametri versionati]
    D --> E[Key Encryption Key - KEK]
    E --> F[Unwrap autenticato della Vault Key]
    F --> G[Decifratura AEAD sul client]
    G --> H[Record disponibili nella sessione sbloccata]
    H --> I[Cifratura AEAD sul client prima del salvataggio]
    I --> J[Server vault: ciphertext, nonce, versione e metadati minimi]
    R[Recovery key privata e separata] --> F
```

| Componente | Proposta |
|---|---|
| Chiave principale | Vault Key casuale a 256 bit per utente; non derivata direttamente dalla password. |
| KDF | Argon2id tramite implementazione verificata; sale casuale univoco e parametri versionati, adeguati agli endpoint. |
| KEK | Chiave di wrapping derivata dalla master password, con separazione dei domini d'uso. |
| Cifratura record | AEAD, ad es. AES-256-GCM, con nonce univoco per chiave e tag di autenticazione. |
| AAD | Identità del vault, record, versione/schema e altri contesti immutabili definiti dal protocollo. |
| Recovery | Secondo wrapping autenticato della Vault Key con chiave di recupero ad alta entropia in possesso dell'utente. |
| Randomness | Generatore di numeri casuali crittograficamente sicuro (CSPRNG). |
| Trasporto | HTTPS/TLS; autenticazione e autorizzazione separate dalla cifratura dei payload. |
| Persistenza | Ciphertext, IV/nonce, tag, wrapped key, sale/parametri KDF e metadati tecnici indispensabili. |

Processo concettuale di inizializzazione:

1. Autenticare l'utente e richiedere nuova master password robusta e indipendente.
2. Generare sul client una Vault Key e un sale casuale; derivare la KEK con Argon2id.
3. Proteggere (wrap) la Vault Key mediante schema autenticato e nonce appropriato.
4. Generare una recovery key ad alta entropia, creare il secondo wrapping, mostrarla al solo utente e richiedere la conferma di conservazione.
5. Inviare al server esclusivamente i materiali cifrati e i parametri pubblici necessari.
6. Sbloccare in memoria locale per la sessione; cifrare localmente ogni record prima di trasmetterlo.

La specifica del protocollo crittografico, del formato dei record e dei parametri KDF deve essere redatta con uno specialista, validata con test vector e sottoposta a revisione prima dell'utilizzo. Non inventare algoritmi, non riutilizzare nonce, non usare RNG non crittografici, non archiviare master password o chiavi in chiaro, non includere dati segreti nei log. Dimensionare la KDF tramite benchmark sul dispositivo meno potente supportato, senza scendere sotto i limiti della guidance di sicurezza approvata; imporre anche limiti massimi ai parametri ricevuti dal server per prevenire abusi.

### 6.5 Sincronizzazione, integrità e ciclo di vita

- I record sono identificati da ID opachi e versioni, con aggiornamento condizionale (optimistic concurrency). Se due dispositivi modificano lo stesso elemento, preservare entrambe le revisioni cifrate e risolvere il conflitto localmente.
- AEAD rileva alterazioni del contenuto, non garantisce da solo la freschezza dei dati: progettare un meccanismo di controllo di rollback/replay e un modello di fiducia per le revisioni. Non promettere protezione completa contro server malevoli senza prova del protocollo.
- La ricerca locale opera solo su record decifrati nella sessione. Evitare la persistenza di plaintext in IndexedDB, localStorage, service worker cache, file temporanei o strumenti di analytics.
- Il blocco invalida lo stato applicativo, rilascia le chiavi e pulisce i buffer dove tecnicamente possibile. In JavaScript non è garantita la cancellazione immediata di tutte le copie in memoria; il browser e gli appunti del sistema operativo restano parte del modello di rischio.
- Il server vede comunque metadati tecnici quali identificativo account, traffico, numero/dimensione dei record e orari di accesso. Documentare e minimizzare tali dati; non includere titoli, URL, cartelle o username in chiaro.
- Revisioni, snapshot e backup devono conservare unicamente payload cifrati. Cancellazione effettiva e scadenza delle copie di backup seguono policy documentate. La revoca di un dispositivo limita gli accessi futuri, ma non può cancellare copie di segreti già acquisite dallo stesso.

### 6.6 Cambio e recupero master password

- **Cambio password della dashboard:** non cambia la Vault Key né consente lo sblocco.
- **Cambio master password:** richiede sblocco con credenziale corrente o recovery key; deriva una nuova KEK e protegge nuovamente la Vault Key con parametri aggiornati. Il wrapping precedente è revocato nei dati correnti.
- **Recupero:** richiede autenticazione valida dell'account e possesso della recovery key. Nessuna chiave in escrow per Admin/Owner nel Personal Vault. Una nuova password di login non è una recovery key.
- **Perdita di entrambe:** il vault non è recuperabile mediante supporto amministrativo; solo un reset distruttivo esplicitamente confermato, secondo policy, può creare una nuova cassaforte vuota.
- **Compromissione della Vault Key o recovery key:** prevedere rotazione appropriata, nuova cifratura dei dati e rinnovo delle credenziali conservate. Cambiare la sola master password non neutralizza una chiave o una copia già sottratta.

### 6.7 Generazione e controllo delle password

Generare password in locale mediante CSPRNG e campionamento senza distorsioni, non mediante `Math.random()`. Default proposto: 24 caratteri, configurabile secondo vincoli del servizio di destinazione; fornire anche passphrase basate su liste di parole adeguate. L'entropia mostrata è teorica e dipende dalla distribuzione effettiva del generatore (per caratteri indipendenti uniformi: H = L × log2(N)); non stimare in modo semplicistico la resistenza delle password scelte dall'utente.

Per il report di password compromesse, non inviare password in chiaro o hash completi a terzi. Valutare un dataset locale o un protocollo di ricerca per prefisso hash (k-anonymity), documentandone le limitazioni. Non spedire chiavi API/SSH ai servizi di breach checking.

### 6.8 Personal Vault vs Corporate Vault

| Aspetto | Personal Vault (requisito) | Corporate Vault (estensione) |
|---|---|---|
| Proprietà logica | Identità individuale | Workspace/organizzazione |
| Lettura | Solo utente titolare con chiave | Membri di collezioni autorizzate con chiavi adeguate |
| Chiavi | Individuali, nessun escrow amministrativo | Chiavi di collezione e condivisione esplicita; governance separata da definire |
| Offboarding | Nessun accesso ai segreti per l'Admin; procedura personale di esportazione/cancellazione da definire | Revoca membership, rotazione credenziali condivise, continuità organizzativa |
| Audit | Eventi tecnici minimizzati, mai segreti | Eventi di condivisione e accesso autorizzato, mai segreti |
| Ricerca | Locale e privata | Locale nel perimetro autorizzato |

Il Corporate Vault non è una funzione di accesso al Personal Vault. La revoca di una collezione non può far dimenticare credenziali già viste: quando necessario si devono ruotare le credenziali a monte. Le credenziali aziendali che richiedono continuità operativa devono essere gestite in un sistema condiviso approvato, non esclusivamente nella cassaforte personale di un dipendente.

### 6.9 Threat model e condizioni di rilascio

| Minaccia | Controlli principali | Rischio residuo |
|---|---|---|
| Furto database o backup | Cifratura lato client, KDF robusta, chiavi individuali | Attacco offline contro master password deboli; metadati visibili |
| Admin/Owner curiosi | Autorizzazione e assenza di chiavi/escrow | Compromissione attiva della distribuzione client o di sistemi sottostanti |
| XSS, supply chain, script malevoli | Origine separata, CSP rigorosa, Trusted Types dove supportato, nessuno script terzo, revisione build e dipendenze | Un client alterato può catturare segreti durante lo sblocco |
| Furto sessione | MFA, sessioni brevi, revoca, blocco indipendente | Rischio maggiore su dispositivo già sbloccato |
| Furto dispositivo o malware | Auto-lock, protezione endpoint, nessuna persistenza in chiaro | Keylogger, screenshot, dump e clipboard possono esporre segreti |
| Record alterato o sostituito | AEAD, AAD, versioni, controlli di replay/rollback | Disponibilità e rollback dipendono anche dal modello di fiducia |
| Smarrimento master/recovery | Recovery key offline, backup cifrati, istruzioni di emergenza | Perdita irreversibile senza fattore di recupero |

Raccomandazione: integrare un motore o protocollo password manager consolidato, dopo verifica di compatibilità con isolamento, licenza, recupero e autenticazione richiesti. Non implementare primitive crittografiche proprietarie. Qualora sia inevitabile un nuovo protocollo di composizione, richiedere una revisione crittografica indipendente. La scelta build vs integrate è un gate preliminare, non una decisione già presa.

Il vault web dovrebbe usare un'origine dedicata, sessioni e cookie limitati a tale origine, distribuzione controllata, revisione a più persone per ogni modifica alla build e assenza di codice di terzi. Proteggere pipeline, firma/attestazione artefatti, deploy e accessi di produzione. La separazione di origine riduce il blast radius, ma non impedisce a un operatore con controllo completo della distribuzione di sostituire il client; valutare un client nativo/estensione indipendentemente verificabile se il threat model lo richiede.

**Gate obbligatori:** threat model approvato; verifica del protocollo; penetration test indipendente; test di perdita/recupero, rotazione, sincronizzazione, autorizzazione e isolamento; nessuna vulnerabilità critica/alta irrisolta; istruzioni utente; piano di risposta a incidenti. Nessun segreto reale prima del superamento dei gate.

## 7. Admin Control Center

Pannello del workspace, distinto dall'operatività ordinaria.

| ID | Priorità | Requisito |
|---|---|---|
| ADM-01 | P0 | Elenco membri, ricerca, filtri per stato, ruolo e team; conteggio registrati, invitati, attivi e sospesi. |
| ADM-02 | P0 | Invitare, creare membership, sospendere, riattivare e revocare accessi User nel proprio workspace. |
| ADM-03 | P0 | Inviare reset credenziali sicuri tramite provider identità; mai impostare o leggere password permanenti altrui. Per account globali condivisi, demandare il reset al flusso globale autorizzato. |
| ADM-04 | P0 | Gestire team, dipartimenti, assegnazioni task, progetti e meeting del proprio perimetro. |
| ADM-05 | P0 | Dashboard storage: quota, uso per categoria, trend, file e metadati autorizzati; nessun accesso implicito al contenuto privato. |
| ADM-06 | P0 | Consultare dati anagrafici minimi e profili autorizzati, modificare ruoli inferiori e configurare policy. |
| ADM-07 | P0 | Consultare audit log del workspace, scadenza inviti e anomalie di sicurezza pertinenti. |
| ADM-08 | P0 | Gestione workflow spese e report operativi, con approvazioni delegate. |
| ADM-09 | P1 | Gestire deleghe, custom role limitati, quote avanzate, export e feature flag. |

La dashboard utenti non deve raccogliere indiscriminatamente dati sensibili. Identificativi, informazioni di contatto, stato, ruolo, team e data di creazione sono il nucleo iniziale. Campi ulteriori richiedono finalità, necessità, perimetro, retention e controlli dedicati.

## 8. Owner Control Center

### 8.1 Console globale dedicata

Accesso da percorso/area separata con step-up, MFA resistente al phishing ove tecnicamente possibile, timeout ridotto e audit. Le operazioni privilegiate usano endpoint distinti e non possono essere autorizzate mediante il solo accesso alla pagina.

| ID | Priorità | Requisito |
|---|---|---|
| OWN-01 | P0 | Creare, configurare, sospendere, riattivare e archiviare holding e workspace. |
| OWN-02 | P0 | Gestire Admin, User e ruoli globali autorizzati, delegare e revocare privilegi. |
| OWN-03 | P0 | Abilitare moduli, configurare quote e policy a livello globale e tenant. |
| OWN-04 | P0 | Dashboard con stato servizi, utenti, workspace, storage e indicatori di sicurezza minimizzati. |
| OWN-05 | P0 | Consultare audit globale, stato backup e ripristini; avviare solo operazioni protette e tracciate. |
| OWN-06 | P1 | Creare template e duplicare configurazioni di dashboard per holding/progetto senza copiare segreti o contenuti non autorizzati. |
| OWN-07 | P1 | Report consolidati, allocazione risorse, domini e branding white label. |
| OWN-08 | P1 | Gestire workflow di export, dismissione e ripristino tenant con conferme rafforzate e approvazioni. |
| OWN-09 | P1 | Delegare Super Admin a specifici workspace e limitarne durata e permessi. |

### 8.2 Sezioni previste

`Workspaces`, `Holdings`, `User Management`, `Roles & Policies`, `Security`, `Storage`, `Infrastructure Health`, `Audit Logs`, `Backup & Recovery`, `Module Manager`, `Global Analytics`, `Templates & White Label`, `System Settings`.

Non esporre un editor SQL generico, una shell remota, token di produzione, master password o chiavi di vault nella console. Azioni quali cancellazione tenant, restore e modifica dei privilegi globali richiedono controlli rafforzati; ove vi siano più operatori autorizzati, introdurre doppia approvazione e separazione dei compiti. Prevenire l'eliminazione dell'ultimo Owner attivo senza procedura di successione protetta.

## 9. Workflow e integrazione dei moduli

### 9.1 Onboarding

Owner crea workspace → delega Admin → Admin invita utente con ruolo e team → utente verifica identità, imposta accesso e MFA → vengono attivate membership e policy → utente inizializza volontariamente il Password Vault se abilitato. Ogni passaggio produce evento amministrativo privo di segreti.

### 9.2 Meeting e follow-up

Organizzatore crea meeting → Calendar genera/aggiorna il riferimento evento → invitati ricevono notifica e rispondono → backend autorizza ingresso e token sala → host termina incontro → verbale autorizzato (P1) → decisioni trasformabili in task con assegnatario e scadenza. Cancellazioni e modifiche sincronizzano agenda, RSVP e notifiche.

### 9.3 Nota spese

User crea bozza e allega ricevuta → invia → validazione di policy → approvatore autorizzato accetta o rifiuta → notifica → tracciamento eventuale rimborso → report e audit. Il sistema impedisce duplicazioni accidentali e autoapprovazioni non autorizzate.

### 9.4 Offboarding

Revocare membership e sessioni pertinenti → rimuovere ruoli/team/assegnazioni e accessi condivisi → trasferire risorse aziendali secondo policy → revocare link/token e aggiornare indici → archiviare dati secondo obblighi di conservazione. Se l'utente ha altre membership attive, non disabilitare l'identità globale per il solo offboarding di un tenant. L'accesso personale, l'esportazione preventiva del vault e la cancellazione dell'identità globale seguono una policy esplicita; non consegnare né decifrare i segreti personali all'Admin.

### 9.5 Duplicazione workspace

Selezione di template → scelta moduli e configurazione → revisione di ciò che sarà copiato → creazione nuovo tenant e ID → applicazione config → nomina Admin iniziale → verifica di isolamento → attivazione. Di default, non copiare membership, eventi, task reali, spese, file personali, chiavi, token, audit e segreti. Un eventuale clone dei contenuti aziendali richiede workflow separato e autorizzato.

## 10. Architettura software

### 10.1 Approccio proposto

Monolite modulare per il core business, con servizi specializzati per autenticazione, media, archiviazione oggetti, job asincroni e vault. Il vault costituisce un confine di sicurezza dedicato e non condivide codice client non necessario, privilegi o chiavi con il core gestionale.

```mermaid
flowchart TD
    U[Browser / client] --> G[Reverse proxy / TLS / rate limit]
    G --> F[Frontend dashboard]
    G --> A[Core API / modular monolith]
    F --> A
    U --> V[Vault client - origine dedicata]
    V --> VA[Vault API - payload cifrati]
    A --> ID[Identity provider OIDC]
    VA --> ID
    A --> DB[(PostgreSQL core)]
    VA --> VDB[(Storage vault cifrato e isolato)]
    A --> Q[(Redis / job queue)]
    Q --> W[Worker]
    A --> S[(Object storage)]
    A --> M[Meeting control plane]
    U --> RTC[WebRTC SFU / TURN]
    M --> RTC
    W --> S
    A --> OBS[Logs / metriche / audit]
    VA --> OBS
```

Il data plane media non deve transitare dal normale backend REST. Gli endpoint pubblici devono essere limitati; database, code, storage e strumenti di amministrazione non devono essere direttamente esposti a Internet. Le frecce verso observability indicano solo eventi e metriche sanitizzati.

### 10.2 Stack candidato (non vincolante)

| Layer | Tecnologia proposta | Motivazione |
|---|---|---|
| Frontend web | Next.js, React, TypeScript | UI modulare e tipizzazione. Per il vault, client dedicato con minimo codice e senza SSR dei dati segreti. |
| UI | Tailwind CSS + shadcn/ui | Componenti e design system personalizzabili. |
| API core | NestJS, TypeScript | Moduli di dominio, validazione e testing. |
| Database core | PostgreSQL | Transazioni, vincoli relazionali e ricerca iniziale. |
| Tenant isolation | Filtri server-side + RLS PostgreSQL dove appropriato | Difesa in profondità; test dei ruoli DB, policy e connessioni. |
| Cache/queue | Redis + BullMQ o equivalente | Cache, rate limit, esecuzione job; mai plaintext del vault. |
| Identity | Keycloak o IdP OIDC equivalente | SSO, MFA, account lifecycle. |
| Notes | Tiptap/ProseMirror; Yjs in P1 | Editor strutturato e collaborazione real-time. |
| Calendar | FullCalendar o equivalente | Componenti di visualizzazione eventi, licenze da verificare. |
| Meetings | LiveKit + WebRTC + TURN | Motore multimediale self-hosted e API di controllo. |
| Storage | Object storage S3-compatible | File privati e versionamento. |
| Vault | Motore consolidato oppure client/servizio dedicato con librerie verificate | Riduzione rischio crittografico; decisione dopo valutazione. |
| Search | PostgreSQL full-text; OpenSearch se necessario | Semplicità iniziale, espansione controllata. |
| Real-time | WebSocket/SSE; pub-sub per scaling | Eventi, notifiche, collaborazione. |
| Deploy | Docker, pipeline CI/CD, IaC | Ambienti riproducibili, rollback e audit. |
| Observability | OpenTelemetry, Prometheus/Grafana e log centralizzati | Tracing, alerting e metriche senza dati segreti. |
| Segreti di sistema | Secret manager/KMS dedicato | Credenziali servizi e chiavi infrastrutturali, distinte dalle chiavi del Personal Vault. |

Versioni, licenze, supporto, CVE, costi e compatibilità con l'hosting devono essere verificati e fissati in un registro delle dipendenze prima della scelta definitiva. Non si propone automaticamente Kubernetes per il MVP: introdurlo solo se il carico, la disponibilità o il team operativo lo giustificano.

### 10.3 Organizzazione del repository (proposta)

```text
enterprise-platform/
├── apps/
│   ├── web/                  # Dashboard utente e console
│   ├── api/                  # Monolite modulare
│   ├── worker/               # Job asincroni
│   └── vault-web/            # Client con pipeline e origine dedicate
├── services/
│   └── vault-api/            # Se non adottato un motore già pronto
├── packages/
│   ├── ui/                   # Design system del core
│   ├── contracts/            # DTO e schemi non sensibili
│   ├── authorization/
│   └── configuration/
├── infrastructure/           # IaC, ambienti, deploy
├── docs/                     # Specifiche, ADR, threat model, runbook
└── tests/                    # E2E, isolamento, performance e security
```

La condivisione di package non deve importare nel client vault telemetria, logica amministrativa o codice superfluo. Definire confini espliciti e ownership dei moduli, migrazioni versionate e registrare le decisioni architetturali in ADR.

### 10.4 Principi backend

- Moduli separati per Identity adapter, Workspace, Permissions, Notes, Calendar, Tasks, Projects, Meetings, Finance, Files, Notifications, Search, Analytics, Administration e Audit.
- Controller/API → servizio applicativo → dominio → repository; divieto di scritture dirette tra moduli senza contratto.
- Transazioni e vincoli per operazioni atomiche. Transactional outbox per pubblicazione eventi affidabile, retry con backoff, dead-letter queue e deduplicazione.
- Limiti per workspace e utente, paginazione, idempotency key per operazioni ripetibili e controllo di concorrenza con versione.
- Migrazioni compatibili con rollback applicativo, senza promettere reversibilità di migrazioni distruttive.

## 11. Modello dati

### 11.1 Entità principali (schema logico, non DDL)

Gli identificativi sono opachi (UUID o equivalente). Salvo eccezioni esplicite, le entità operative includono `workspace_id`, identificativo, autore, timestamp UTC, versione e stato appropriato. I riferimenti a risorse tenant-scoped devono verificare anche la consistenza del workspace, preferibilmente con vincoli relazionali compositi.

| Entità / tabella indicativa | Attributi principali |
|---|---|
| `users` | id, idp_subject, email verificata, display_name, locale, timezone, status |
| `holdings` | id, name, status, configuration |
| `workspaces` | id, holding_id, slug, name, status, timezone, quotas, settings |
| `memberships` | workspace_id, user_id, status, joined_at |
| `roles`, `permissions`, `role_permissions` | definizione ruoli e capacità atomiche |
| `role_assignments` | user_id, role_id, scope_type, scope_id, granted_by, expires_at |
| `invitations` | workspace_id, email, role, token_digest, expires_at, status |
| `teams`, `team_members` | workspace, nome, responsabile, membri |
| `projects`, `project_members` | workspace, nome, responsabile, stato, date, membri |
| `resource_acl` | workspace, tipo/id risorsa, soggetto, grant, scadenza |
| `notes`, `note_revisions` | workspace, owner_id, parent_id, project_id, title, content, revision, visibility |
| `tasks`, `task_assignees`, `task_dependencies` | workspace, project_id, parent_id, title, status, priority, dates, assignees |
| `comments`, `attachments` | workspace, risorsa associata, autore, contenuto o file_id |
| `calendars`, `calendar_events`, `event_attendees` | workspace, owner, timezone, intervallo, visibilità, RSVP, riferimento sorgente |
| `meetings`, `meeting_invitations`, `meeting_sessions` | workspace, organizer, event_id, room_id, orari, stato, partecipanti autorizzati |
| `meeting_artifacts` | workspace, meeting_id, tipo, file_id/note_id, retention |
| `expense_claims`, `expense_items`, `expense_approvals` | workspace, requester, project, cost_center, importo, valuta, stato, ricevute, revisione |
| `budgets`, `cost_centers` | workspace, periodo, currency, amount, owner, soglie |
| `folders`, `files`, `file_versions` | workspace, owner, folder, object_key, size, checksum, mime, scan_status, versione |
| `channels`, `channel_members`, `messages` | workspace, partecipanti, testo, data, revisione, stato |
| `notifications`, `notification_preferences` | user, workspace, event_type, resource_ref, read_at, canali |
| `audit_events` | actor_id, scope, action, target_ref, outcome, timestamp, trace_id, metadata sanitizzati |
| `workspace_modules`, `workspace_templates` | moduli, stato, configurazione, schema_version |
| `outbox_events`, `job_runs` | event_id, schema, scope, stato, retry, timestamp |
| `integration_connections` | scope, provider, scopes OAuth, secret_ref, status |

Una tabella ACL polimorfica è soltanto una proposta logica: l'implementazione deve garantire integrità referenziale, ownership e scope, eventualmente con tabelle di grant specifiche per tipo di risorsa. Non duplicare l'hash della password nel database core se gestito dall'IdP. I token degli inviti devono essere protetti, e quelli OAuth custoditi separatamente con accesso limitato.

### 11.2 Schema relazionale concettuale

```mermaid
erDiagram
    HOLDINGS o|--o{ WORKSPACES : groups
    USERS ||--o{ MEMBERSHIPS : joins
    WORKSPACES ||--o{ MEMBERSHIPS : contains
    WORKSPACES ||--o{ TEAMS : contains
    WORKSPACES ||--o{ PROJECTS : contains
    WORKSPACES ||--o{ NOTES : owns
    WORKSPACES ||--o{ FILES : owns
    WORKSPACES ||--o{ TASKS : owns
    WORKSPACES ||--o{ CALENDAR_EVENTS : owns
    WORKSPACES ||--o{ MEETINGS : owns
    WORKSPACES ||--o{ EXPENSE_CLAIMS : owns
    PROJECTS o|--o{ TASKS : groups
    PROJECTS o|--o{ NOTES : groups
    PROJECTS o|--o{ EXPENSE_CLAIMS : allocates
    TASKS ||--o{ TASK_ASSIGNEES : assigns
    USERS ||--o{ TASK_ASSIGNEES : receives
    MEETINGS ||--o| CALENDAR_EVENTS : schedules
    NOTES ||--o{ NOTE_REVISIONS : versions
    USERS ||--o| PERSONAL_VAULTS : owns
    PERSONAL_VAULTS ||--o{ VAULT_RECORDS : stores
```

Il diagramma rappresenta relazioni logiche, non implica un database condiviso tra core e vault.

### 11.3 Persistenza Password Vault (isolata)

| Entità | Campi indicativi |
|---|---|
| `personal_vaults` | vault_id, opaque_owner_subject, schema_version, status, created_at |
| `vault_key_envelopes` | vault_id, envelope_id, purpose, kdf_params, salt, wrapped_key, nonce, algorithm_version |
| `vault_records` | vault_id, record_id, ciphertext, nonce, version, crypto_version, sync_state |
| `vault_record_revisions` | vault_id, record_id, version, ciphertext, nonce, retention_until |
| `vault_device_sessions` | vault_id, session_id, device_ref, created_at, revoked_at |

Il tag di autenticazione può essere incluso nel ciphertext secondo il formato AEAD scelto. Il server non memorizza master password, recovery key, Vault Key o segreti in chiaro. Il design finale deve definire le regole di AAD, nonce, key wrapping, serializzazione canonica, controllo integrità e migrazione dei formati; questa tabella non è un protocollo crittografico implementabile senza ulteriori specifiche.

## 12. API e integrazioni

### 12.1 Convenzioni

- REST JSON con prefisso `/api/v1`, schema OpenAPI, autenticazione e versionamento.
- Contesto workspace ricavato e validato tramite sessione/membership; gli ID forniti dal client non dimostrano autorizzazione.
- Codici HTTP semantici: 400 validazione, 401 autenticazione, 403/404 accesso negato secondo policy anti-enumerazione, 409 conflitto, 429 rate limit.
- Formato errori coerente (problem details), senza stack trace, segreti o dettagli su altri tenant.
- Paginazione a cursore quando utile, filtri validati, limiti dimensione payload, date ISO 8601.
- Versioni/ETag per aggiornamenti concorrenti; idempotency key per creazione e azioni ripetibili.
- WebSocket/SSE per aggiornamenti e notifiche, con riesame accessi e revoca delle sottoscrizioni.

### 12.2 Endpoint core indicativi

| Metodo e percorso | Funzione | Scope minimo |
|---|---|---|
| `GET /api/v1/me` | Profilo e membership | Utente autenticato |
| `GET /api/v1/workspaces` | Workspace accessibili | Utente autenticato |
| `POST /api/v1/owner/workspaces` | Crea workspace | Owner/delega specifica |
| `POST /api/v1/owner/workspaces/{w}/clone` | Duplica configurazione | Owner/delega specifica |
| `GET /api/v1/workspaces/{w}/members` | Elenco membri autorizzato | Permesso directory/admin |
| `POST /api/v1/workspaces/{w}/invitations` | Invita membro | Admin/delega |
| `PATCH /api/v1/workspaces/{w}/members/{u}` | Modifica membership | Admin/delega |
| `GET/POST /api/v1/workspaces/{w}/notes` | Elenco/creazione note | Permessi note |
| `GET/PATCH/DELETE /api/v1/workspaces/{w}/notes/{id}` | Leggi/modifica/elimina nota | ACL della risorsa |
| `GET/POST /api/v1/workspaces/{w}/tasks` | Elenco/creazione task | Permessi task |
| `POST /api/v1/workspaces/{w}/tasks/{id}/assign` | Assegnazione task | Permesso di assegnazione |
| `GET/POST /api/v1/workspaces/{w}/projects` | Elenco/creazione progetti | Project membership/creazione |
| `GET/POST /api/v1/workspaces/{w}/events` | Eventi calendario | Permessi calendario |
| `POST /api/v1/workspaces/{w}/events/{id}/rsvp` | Rispondi a invito | Partecipante |
| `GET/POST /api/v1/workspaces/{w}/meetings` | Elenco/creazione meeting | Permessi meeting |
| `POST /api/v1/workspaces/{w}/meetings/{id}/join-token` | Token sala breve | Invitato/partecipante autorizzato |
| `GET/POST /api/v1/workspaces/{w}/expenses` | Elenco/creazione spese | Permessi personali/delegati |
| `POST /api/v1/workspaces/{w}/expenses/{id}/submit` | Invia richiesta | Richiedente |
| `POST /api/v1/workspaces/{w}/expenses/{id}/approve` | Approva revisione | Approvatore delegato |
| `POST /api/v1/workspaces/{w}/files/upload` | Autorizza upload | Permessi storage |
| `GET /api/v1/workspaces/{w}/files/{id}/download` | Autorizza download | ACL file |
| `GET /api/v1/workspaces/{w}/search` | Ricerca autorizzata | Membership attiva |
| `GET /api/v1/me/notifications` | Notifiche proprie | Utente autenticato |
| `GET /api/v1/workspaces/{w}/admin/analytics` | KPI amministrativi | Admin/delega |
| `GET /api/v1/workspaces/{w}/admin/audit` | Registro workspace | Permesso audit |
| `GET /api/v1/owner/audit` | Registro globale | Permesso globale audit |

### 12.3 API Vault (servizio/origine dedicati)

Gli endpoint non ricevono segreti in chiaro, incluse master password e recovery key. Lo scope è sempre l'identità corrente autorizzata, mai il ruolo gerarchico.

| Metodo e percorso indicativo | Funzione |
|---|---|
| `POST /vault/v1/me/initialize` | Inizializza vault con envelope e parametri pubblici |
| `GET /vault/v1/me/envelopes` | Recupera key envelope cifrati |
| `PUT /vault/v1/me/envelopes` | Aggiornamento controllato degli envelope cifrati |
| `GET /vault/v1/me/records` | Sincronizza record cifrati e versioni |
| `POST /vault/v1/me/records` | Crea record cifrato |
| `PUT /vault/v1/me/records/{id}` | Aggiorna record cifrato con controllo versione |
| `DELETE /vault/v1/me/records/{id}` | Elimina record secondo retention |
| `GET /vault/v1/me/export` | Scarica bundle cifrato autenticabile |
| `POST /vault/v1/me/reset` | Reset distruttivo, con step-up e conferme |

Nessun endpoint `admin/decrypt`, `owner/export-plaintext` o recupero di chiavi personali per conto di terzi. L'unwrap delle chiavi, la verifica della master password tramite decifratura autenticata, la ricerca e la generazione password sono operazioni locali. Il servizio deve impedire sostituzioni non autorizzate di envelope e proteggere da modifiche distruttive anche a seguito di furto della sola sessione; definire step-up e prova di possesso nel protocollo finale.

### 12.4 Eventi di dominio

Esempi: `user.invited`, `membership.revoked`, `task.assigned`, `task.completed`, `meeting.scheduled`, `meeting.ended`, `expense.submitted`, `expense.approved`, `file.quarantined`, `workspace.created`, `workspace.suspended`. Ogni evento contiene ID, timestamp, versione schema e scope. I messaggi del dominio vault sono limitati agli eventi tecnici indispensabili e non contengono record decifrati o metadati descrittivi.

Integrazioni esterne future: OAuth con scope minimi, revoca, rotazione e scadenza, verifica delle firme webhook, protezione replay e SSRF, retry limitati e audit. Nessun connettore deve ottenere accesso implicito a tutti i workspace.

## 13. Sicurezza e protezione dei dati

### 13.1 Controlli trasversali

| ID | Requisito |
|---|---|
| SEC-01 | Autenticazione secondo guidance aggiornata: password lunghe, blocklist, rate limiting, supporto password manager, nessun cambio periodico obbligatorio in assenza di compromissione. |
| SEC-02 | Hash delle password di login mediante funzione adattiva e salata (es. Argon2id se gestite internamente e compatibile con i requisiti applicabili), mai plaintext. KDF del vault separata. |
| SEC-03 | TLS in transito, cifratura a riposo per database e backup, chiavi di sistema custodite in secret manager/KMS con accesso limitato. |
| SEC-04 | Autorizzazione server-side per oggetto e azione. Negazione predefinita e separazione tenant in DB, object storage, cache, ricerca e job. |
| SEC-05 | Protezione da injection, XSS, CSRF, SSRF, IDOR/BOLA, clickjacking, abuso upload, accesso anomalo e credential stuffing. |
| SEC-06 | Sessioni con cookie Secure, HttpOnly e SameSite ove applicabile; rotazione e revoca. Evitare token persistenti in localStorage. |
| SEC-07 | Audit immutabile o resistente alle manomissioni, accessi segregati e retention; registrare azioni privilegiate, esiti, scope e correlazione senza segreti. |
| SEC-08 | SAST, DAST, scansione dipendenze/container, secret scanning, SBOM e aggiornamento periodico con priorità CVE. |
| SEC-09 | Backup cifrati in ambiente isolato, test di ripristino, versionamento, piano disaster recovery e incident response. |
| SEC-10 | Necessità di autenticazione rafforzata per ruolo Owner, operazioni ad alto impatto e accesso amministrativo. |
| SEC-11 | Segregazione sviluppo/staging/produzione; dati sintetici fuori produzione e accessi tecnici temporanei. |
| SEC-12 | Threat modeling di ogni modulo critico; verifica secondo OWASP ASVS, con livello di assurance deciso in base al rischio e approfondimenti dedicati al vault. |
| SEC-13 | Separazione chiavi infrastruttura, identità di servizio, vault, token media e credenziali delle integrazioni. |
| SEC-14 | Policy di redazione: nessuna password, token, codici MFA, recovery key o contenuto vault nei log, telemetry, ticket o messaggi di errore. |

### 13.2 Privacy e GDPR

Nel caso di trattamento soggetto al GDPR, occorre progettare secondo minimizzazione, limitazione delle finalità, conservazione proporzionata e sicurezza; determinare ruoli di titolare/responsabile per holding, società e provider. Il progetto deve includere:

- Inventario dati, flussi, finalità, basi giuridiche e soggetti autorizzati.
- Informative, procedure per esercizio dei diritti, conservazione, cancellazione e export dei dati applicabili.
- Accordi con fornitori e responsabili, disciplina dei trasferimenti extra SEE ove pertinenti, gestione sub-responsabili.
- Valutazione preventiva dei rischi e DPIA quando richiesta (es. trattamenti ad alto rischio).
- Valutazione specifica della disciplina lavoristica per monitoraggio, analytics dei dipendenti, presenza, registrazione e trascrizione meeting; non presumere che il consenso sia sempre una base giuridica appropriata nel rapporto di lavoro.
- Registro e gestione dei data breach; notifica all'autorità entro i termini applicabili, incluso il termine di 72 ore previsto dall'art. 33 GDPR ove ricorrano le condizioni.

Il vault personale richiede una policy dedicata, con chiarimento di quali credenziali sono ammesse, chi controlla account e ciphertext, eventuale accesso dopo cessazione del rapporto, procedure di esportazione e cancellazione. L'impossibilità di decifrare non elimina automaticamente gli obblighi giuridici sul trattamento dei metadati e dei dati cifrati. Non qualificare il software come conforme al GDPR soltanto per l'adozione di misure tecniche.

### 13.3 Retention e classificazione

Classificazioni iniziali: `internal`, `confidential`, `restricted`; eventuale classe `public` solo per condivisioni esplicitamente autorizzate. Controlli e retention in funzione della classe e della categoria del dato. Definire e approvare periodi per file, note, chat, spese, registrazioni, audit, account dismessi e backup. La cancellazione logica non equivale a cancellazione definitiva; documentare necessità, eccezioni legali e scadenza delle copie. Nessuna durata obbligatoria universale è assunta in questo documento.

## 14. Requisiti non funzionali

### 14.1 Target iniziali da validare

I seguenti valori sono obiettivi proposti, non performance misurate o SLA contrattuali. Revisione obbligatoria dopo definizione di utenti, concorrenza, storage, profilo di carico e budget.

| ID | Area | Target iniziale |
|---|---|---|
| NFR-01 | Disponibilità core | 99,9% mensile come obiettivo di servizio, con perimetro e modalità di misura documentati. |
| NFR-02 | Tempo API | p95 ≤ 500 ms per CRUD comuni sotto carico di riferimento; escluse operazioni asincrone, upload e media. |
| NFR-03 | Ricerca | p95 ≤ 1,5 s per query ordinarie su dataset di riferimento. |
| NFR-04 | UI | LCP p75 ≤ 2,5 s nelle condizioni di test concordate; feedback immediato per azioni asincrone. |
| NFR-05 | Recovery | Obiettivo iniziale RPO ≤ 1 ora, RTO ≤ 4 ore per core e persistenza vault; verificare fattibilità e restore selettivo. |
| NFR-06 | Riunioni | Dimensionare/testare per numero di stanze, partecipanti, bitrate, TURN, browser e condizioni di rete da concordare; misurare join, packet loss e reconnect. |
| NFR-07 | Accessibilità | Obiettivo WCAG 2.2 AA, navigazione tastiera, contrasto, focus, etichette e screen reader. |
| NFR-08 | Compatibilità | Versioni recenti supportate di Chrome, Firefox, Safari, Edge; matrice dispositivi/browser esplicita. |
| NFR-09 | Scalabilità | Aumentare capacità API/worker/storage/media indipendentemente quando necessario, senza perdita di isolamento. |
| NFR-10 | Manutenibilità | Documentazione API, moduli con confini definiti, migrazioni versionate, runbook operativi e ADR. |
| NFR-11 | Portabilità | Export dei dati in formati documentati, deploy riproducibile e piano di uscita dalle dipendenze critiche. |
| NFR-12 | Localizzazione | Italiano/inglese come proposta, fusi orari IANA, formati locali e supporto valute ISO 4217. |

### 14.2 Operatività e deployment

- Ambienti separati `development`, `staging`, `production`; pipeline con build immutabili, test automatici, approvazione release e rollback.
- Monitorare disponibilità, error rate, latenza, saturazione DB, queue lag, object storage, backup e stato dei servizi media/vault senza contenuti riservati.
- Health/readiness checks protetti, alert con severità, runbook per guasti e incidenti.
- Backup coerenti con database, oggetti e materiali cifrati necessari al recupero. Il restore del vault non sostituisce la recovery key dell'utente.
- Test periodici di ripristino globale e per tenant, verifica degli ACL e delle revoche dopo restore; non sovrascrivere dati di altri tenant per ripristinare uno solo.
- Definire SLI/SLO distinti per core, media e vault. La registrazione meeting può essere un carico asincrono separato.

## 15. Testing e criteri di accettazione

### 15.1 Strategia

Unit test su dominio e policy; integration test su database, IdP, storage e code; contract test OpenAPI/eventi; E2E per i workflow critici; test di accessibilità e compatibilità; load/stress test su carichi rappresentativi; test di sicurezza e ripristino. Per il vault: test vector, errori di decifratura, nonce, AAD, wrapping, recovery, sincronizzazione e manipolazioni del client/protocollo, oltre a revisione indipendente.

### 15.2 Scenari di accettazione minimi

| ID | Scenario | Esito atteso |
|---|---|---|
| AC-01 | Utente invitato imposta password e completa autenticazione | Accede solo al workspace autorizzato; invito non riutilizzabile. |
| AC-02 | User tenta accesso API Admin/Owner e alterazione ruolo | Operazioni negate dal backend e registrate quando opportuno. |
| AC-03 | Identità membro A tenta di leggere ID di nota/file/task del tenant B | Nessun dato, metadato, anteprima o risultato di ricerca esposto. |
| AC-04 | Admin sospende una membership | Accesso a quel tenant revocato, inclusi realtime e nuove URL firmate; altre membership non alterate. |
| AC-05 | Due utenti modificano una nota o task contemporaneamente | Conflitto gestito o merge coerente, senza perdita silenziosa. |
| AC-06 | Utente crea meeting e invita un collega | Evento, invito, reminder e RSVP coerenti; non invitato non ottiene token sala. |
| AC-07 | Meeting audio/video con perdita temporanea della rete | Riconnessione controllata, riconvalida dei permessi e stato UI coerente. |
| AC-08 | Evento ricorrente durante cambio ora legale (P1) | Orario locale e ricorrenze conformi alle regole dichiarate. |
| AC-09 | User sottopone nota spese e tenta autoapprovazione | Richiesta valida, autoapprovazione negata; approvatore delegato può decidere e l'esito è tracciato. |
| AC-10 | Upload malware, file eccessivo o quota superata | Quarantena/rifiuto; download bloccato finché non autorizzato e validato. |
| AC-11 | Owner duplica template workspace (P1) | Nuovo tenant e configurazione, nessuna credenziale o contenuto personale copiato. |
| AC-12 | Utente inizializza vault e salva credenziale sintetica | Record leggibile solo sul client sbloccato; richieste, DB, log e backup non contengono plaintext. |
| AC-13 | Admin e Owner tentano accesso e decifratura vault altrui | Nessun accesso funzionale o chiave di decifratura disponibile tramite il modello previsto. |
| AC-14 | Admin invia reset login | Utente può recuperare l'account, ma vault rimane cifrato e bloccato. |
| AC-15 | Master password errata o record manomesso | Decifratura fallisce; nessun segreto parziale mostrato e dati validi non sovrascritti. |
| AC-16 | Utente perde master password, possiede recovery key | Dopo login valido e verifica locale può recuperare il vault e impostare un nuovo wrapping. |
| AC-17 | Utente perde master password e recovery key | Nessun recupero amministrativo del contenuto; eventuale reset esplicitamente distruttivo. |
| AC-18 | Auto-lock, logout e revoca sessione vault | Chiavi e dati non più disponibili via UI; nessuna persistenza plaintext; limiti del runtime documentati. |
| AC-19 | Due dispositivi aggiornano contemporaneamente un record vault | Conflitto rilevato, revisioni cifrate preservate, risoluzione locale. |
| AC-20 | Global Search, AI, telemetry e notifiche interrogano risorse | Nessun contenuto del vault indicizzato, decifrato o inoltrato. |
| AC-21 | Restore di backup di un singolo tenant | Integrità verificata; nessun dato di altro tenant alterato o esposto; ACL/revoche riesaminate. |
| AC-22 | Esportazione vault e ripristino su ambiente test | Bundle cifrato, verificabile e recuperabile dall'utente tramite materiale appropriato. |
| AC-23 | Cambio ruolo o accesso revocato durante una sottoscrizione realtime | Nessun nuovo evento riservato consegnato dopo revoca entro il limite operativo documentato. |
| AC-24 | Admin consulta log e report utenti | Sono visibili solo dati necessari e autorizzati; nessuna password, token o contenuto vault. |

I test utilizzano dati sintetici e non password personali reali. L'assenza di errori in questi scenari non costituisce certificazione di sicurezza.

### 15.3 Definition of Done

Per ogni requisito consegnato: codice revisionato; autorizzazioni testate; verifiche positive e negative; UI accessibile; migrazioni e operazioni distruttive documentate; logging sanitizzato; test automatici in CI; aggiornamento OpenAPI e documentazione; gestione errori; criteri di accettazione verificati. Per il rilascio in produzione: backup/restore testati, assenza di vulnerabilità critiche/alte irrisolte nei componenti rilasciati, monitoraggio e incident response disponibili, decisioni privacy e di sicurezza approvate.

## 16. Roadmap

Non vengono stimate date o costi senza dati su team, complessità, capacità, dipendenze e infrastruttura. La sequenza è proposta; alcune attività possono procedere in parallelo dopo la definizione dei contratti stabili.

| Fase | Deliverable | Gate di uscita |
|---|---|---|
| 0 — Discovery | Requisiti, ownership dati, threat model, prototipi UI, decisioni architetturali, benchmark preliminari | Perimetro, ruoli, budget e policy approvati. |
| 1 — Foundation | Identity, workspace, database, RBAC/ACL, audit, CI/CD, layout e console base | Isolamento tenant e autenticazione verificati. |
| 2 — Productivity | Overview, Notes, Tasks, Calendar, Projects, Storage, Notifications, Search | Workflow principali E2E e ACL verificati. |
| 3 — Management | Admin/Owner, Expenses, analytics, quote e backup | Gestione utenti/spese e ripristino verificati. |
| 4 — Meetings | Motore media self-hosted o equivalente, audio/video, inviti, schermo e moderazione | Test rete, token, capacità e sicurezza media. |
| 5 — Personal Vault | Client isolato, motore/protocollo, cifratura, recovery, sync, generatore e export | Gate di §6.9; revisione indipendente prima dei segreti reali. |
| 6 — MVP release | Rilascio controllato dei moduli P0, formazione, supporto e osservabilità | Tutti gli AC P0 applicabili superati; gate specifici completati. |
| 7 — P1 | Manager/Guest/Super Admin, collaborazione real-time, chat, registrazioni autorizzate, report, clone/white label, approfondimenti vault | Validazione singoli moduli e governance accessi. |
| 8 — P2 | HR, CRM, automazioni, AI, Corporate Vault, app/estensioni, integrazioni evolute | Valutazione separata valore/rischio e risorse. |

Fasi 4 e 5 rappresentano stream specialistici avviabili prima se il team lo consente. Se uno stream non supera i gate, il core può essere pubblicato come release parziale con funzionalità disabilitata: non chiamare completa una versione priva di requisiti P0 promessi. In particolare, non rilasciare un sostituto insicuro del vault per rispettare una milestone.

### 16.1 Checklist MVP

- [ ] Requisiti, matrice ruoli, modello tenant e policy offboarding approvati.
- [ ] Autenticazione, MFA, sessioni, inviti, reset sicuro e isolamento tenant.
- [ ] Database, migrazioni, storage privato, audit e pipeline.
- [ ] Overview, Notes, Calendar, Tasks e Projects.
- [ ] Meetings interni con audio/video e inviti.
- [ ] Expenses con giustificativi e approvazioni.
- [ ] Notifiche, ricerca e profilo utente.
- [ ] Admin Control Center e Owner Control Center.
- [ ] Personal Vault con gate crittografici e sicurezza completati.
- [ ] Test E2E, isolamento, carico, accessibilità e penetration test.
- [ ] Backup/restore, incident response, privacy e documentazione.
- [ ] Release, monitoraggio e procedure di supporto.

## 17. Decisioni aperte e rischi

### 17.1 Decisioni da validare con l'Owner

| ID | Decisione | Impatto |
|---|---|---|
| DEC-01 | Uso esclusivamente interno o commercializzazione SaaS? | Contratti, provisioning, billing, supporto, isolamento e disponibilità. |
| DEC-02 | Numero utenti, workspace, concorrenza meeting, crescita e volume file | Capacità, costi, performance, quote e test. |
| DEC-03 | Cloud gestito, self-hosted su VPS/server o on-premise | Operatività, disponibilità, backup, ubicazione e responsabilità. |
| DEC-04 | Workspace per holding, per società o per progetto isolato | Modello dati, governance, reporting e membership. |
| DEC-05 | Perimetro effettivo Admin e Owner; ruoli delegati | Privilegi, approvazioni, responsabilità e audit. |
| DEC-06 | Personal Vault per credenziali lavorative individuali o anche strettamente private? Accesso e export dopo offboarding? | Proprietà, continuità del lavoro, rischio e privacy. Prima della messa in produzione è indispensabile chiarire questi aspetti. |
| DEC-07 | Build vs integrazione di un password manager consolidato; web vs client dedicato | Licenze, rischio crittografico, costi, threat model e audit. |
| DEC-08 | Recovery e backup del vault; modalità/dispositivi supportati | Possibilità di perdita irreversibile, UX e responsabilità. |
| DEC-09 | Recording meeting, E2EE, guest esterni e conservazione | Privacy, banda, sicurezza e compatibilità tra modalità di servizio. |
| DEC-10 | Frequenza, titolari e limiti delle approvazioni spesa; valute e contabilità | Modello finance e autorizzazioni. |
| DEC-11 | Retention per categoria, responsabilità privacy e ubicazione dati | Conformità, cancellazione e restore. |
| DEC-12 | Team, budget, priorità definitive, scadenze e approvatori release | Roadmap realistica, stime e allocazione risorse. |

### 17.2 Registro rischi iniziale

| Rischio | Impatto potenziale | Mitigazione |
|---|---|---|
| Scope eccessivo per una prima versione | Ritardi, qualità insufficiente | Roadmap incrementale, backlog P0/P1/P2 e gate. |
| Isolamento tenant errato | Esfiltrazione dati tra società | Policy centralizzate, filtri, RLS ove utile, test negativi su ogni dominio. |
| Privilegi amministrativi eccessivi | Accessi impropri e danni operativi | Least privilege, separazione compiti, step-up, audit e deleghe limitate. |
| Vulnerabilità client vault | Furto credenziali | Motore consolidato, origine separata, protezione supply chain, audit indipendente. |
| Perdita materiale di recupero vault | Dati irrecuperabili | Recovery key offline, formazione e test di recupero. |
| Dipendenza da account personali per servizi aziendali | Interruzione dopo offboarding | Sistema credenziali aziendali condiviso e rotazione; nessun accesso forzato al vault personale. |
| Problemi rete/capacità video | Meeting inutilizzabili o costosi | SFU/TURN, benchmark, quote, monitoraggio e fallback audio. |
| Costi storage e backup sottostimati | Aumento costi e impossibilità di restore | Quote, retention, prove restore, budget e monitoraggio. |
| Dipendenze non manutenute o licenze incompatibili | Vulnerabilità e vincoli di distribuzione | SBOM, due diligence licenze, aggiornamenti, alternative e piano di uscita. |
| Raccolta dati eccessiva sui dipendenti | Rischio legale e di privacy | Minimizzazione, policy, valutazione legale e controllo degli accessi. |

## 18. Riferimenti tecnici

Riferimenti utilizzati per orientare le scelte di autenticazione, crittografia, multi-tenancy, privacy e media. Consultare la versione applicabile alla progettazione effettiva e verificare documentazione, licenze e standard di ogni dipendenza prima di rilasciare.

- [NIST SP 800-63B-4 — Digital Identity Guidelines: Authentication and Authenticator Management](https://csrc.nist.gov/pubs/sp/800/63/B/4/final), pubblicazione luglio 2025.
- [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
- [OWASP Cryptographic Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html).
- [OWASP Multi-Tenant Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html).
- [OWASP Application Security Verification Standard (ASVS)](https://owasp.org/www-project-application-security-verification-standard/).
- [Regolamento (UE) 2016/679 — GDPR](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32016R0679), in particolare artt. 5, 25, 28, 32, 33, 35 e disciplina dei trasferimenti applicabile.
- [LiveKit — Self-hosting](https://docs.livekit.io/transport/self-hosting/).
- [LiveKit — Encryption overview](https://docs.livekit.io/transport/encryption/).
- [W3C — Web Content Accessibility Guidelines (WCAG) 2.2](https://www.w3.org/TR/WCAG22/).

---

**Fine della specifica v1.0.** Questo documento è un baseline SRS/architetturale, non sostituisce le specifiche esecutive dei singoli componenti, il DDL definitivo, il contratto OpenAPI completo, il threat model formale, la valutazione legale o il protocollo crittografico revisionato. Non sono stati sviluppati o collaudati componenti software nell'ambito della redazione.
