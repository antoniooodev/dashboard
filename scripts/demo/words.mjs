// What the demonstration writes, in every language of the interface.
const tables = {
  en: ["Code", "Description", "Quantity", "Unit price (€)", "Amount"],
  it: ["Codice", "Descrizione", "Quantità", "Prezzo unitario (€)", "Importo"],
  es: ["Código", "Descripción", "Cantidad", "Precio unitario (€)", "Importe"],
  fr: ["Code", "Désignation", "Quantité", "Prix unitaire (€)", "Montant"],
  de: ["Code", "Beschreibung", "Menge", "Einzelpreis (€)", "Betrag"],
};
export const words = {
  en: {
    folders: ["Clients", "Contracts", "Orders", "Ideas"],
    note: [
      "Notes from the kickoff",
      "The first meeting with Aurora went well.\n\n## Decisions\n\n- The pilot starts on Monday\n- One contact on each side\n\n## Next steps\n\n1. Sign the agreement\n2. Order the workstations\n3. Send the calendar",
    ],
    guide: [
      "Plan for the launch",
      "Write here as on a page. Type **/** to insert a block, or select some words to change them.\n\n## Before\n\n- [x] Agree on the *date*\n- [ ] Read the texts again\n- [ ] Try the page on a phone\n\n## Who does what\n\n| What | Who | By |\n| --- | --- | --- |\n| Texts | Giulia | Monday |\n| Pictures | Studio | Wednesday |\n| Trial | Everybody | Friday |\n\n> A launch is ready when somebody new can use it alone.\n\n---\n\n## Open questions\n\n1. Who answers on the first day?\n2. ~~Do we need a second trial?~~ No, one is enough",
    ],
    contract: [
      "Agreement with Aurora",
      "Between **Studio Atlas** and **Aurora**, both invented for this demonstration.\n\n## 1. What is agreed\n\nStudio Atlas designs and maintains the customer portal of Aurora.\n\n## 2. Duration\n\nTwelve months. Each party can leave with thirty days’ written notice.\n\n## 3. Price\n\n1,200 euros a month plus VAT, paid within thirty days.\n\n## 4. Signatures\n\n| For Studio Atlas | For Aurora |\n| --- | --- |\n|   |   |\n\nOpen this file and choose “Sign” to try it.",
    ],
    order: ["Office order", "Order no. 2031", "Supplier:", "Date"],
    products: [
      "27-inch monitor",
      "Ergonomic chair",
      "A4 paper",
      "Design software licence",
    ],
    sums: ["Shipping", "Loyalty discount", "Subtotal", "VAT 22%", "Total"],
    events: ["Lunch with the team", "Portal review", "Focus time"],
    meeting: "Check-in with Giulia",
    tasks: ["Sign the agreement with Aurora", "Check the office order"],
    plan: {
      release: "Release of the new customer area",
      design: "Design the screens",
      logos: "Collect the logos",
      look: "Choose colours and typefaces",
      texts: "Write the texts",
      trial: "Try it with five customers",
      steps: ["Home page", "Sign-in", "Orders", "Invoices"],
    },
    first: [
      "Hi! I’m Giulia, a simulated colleague. In this demonstration I write to you so you can try the messages. Answer me whenever you like.",
      "I put the agreement with Aurora on your desk in Documents, under Clients, Contracts. Can you sign it?",
    ],
    project:
      "The new version of the portal is ready to try. Who has ten minutes to look at it?",
    idle: [
      "Two orders are in Expenses, split into products, shipping and VAT. The one from Officina Meccanica Verdi keeps its Excel file: open it from there.",
      "Remember that we’re meeting today. The time is beside Meetings in the menu.",
      "I moved two tasks forward. If you finish yours, the check mark in the menu turns green.",
      "Point at a message to answer it, react to it or pin it. With @ you call somebody by name.",
    ],
    parcel: {
      name: "Material for Aurora",
      text: [
        "Texts for the home page",
        "Where to start\n\nA portal that answers before the customer asks.\n\n## Three promises\n\n- Every invoice in one place\n- Help within a day\n- No password to remember",
      ],
      questions: [
        "Questions for the kickoff",
        "1. Who approves the texts?\n2. When do the logos arrive?\n3. How many people try it first?",
      ],
      note: "Here is the material for Aurora. Accept it and it lands on your desk.",
    },
    called:
      "I tried to call you: with the handset at the top of a chat you can call me too, and I answer. My voice is recorded, but the call is real.",
    busy: "I can’t answer right now: the hidden browser that gives me a voice is missing on this computer. With a real colleague the call would start.",
    greeting:
      "Hi, this is Giulia, the simulated colleague. If you hear me, the sound works. Now you can try your microphone, the camera and sharing the screen. Hang up whenever you like.",
    taken: "Thanks for the files, I accepted them. They are on my desk.",
    hello: "Hi! Good to hear from you. How is it going?",
    thanks: "You’re welcome! Write whenever you need.",
    file: "Got it. You’ll find everything in Documents, in the Clients folder.",
    meeting_answer: "Yes, the time works for me. See you there.",
    question: "Good question. Let me check and I’ll tell you.",
    other: [
      "Perfect, I’ll take care of it.",
      "Understood. I’ll update you by this evening.",
      "Sounds good to me!",
    ],
  },
  it: {
    folders: ["Clienti", "Contratti", "Ordini", "Idee"],
    note: [
      "Appunti dal primo incontro",
      "Il primo incontro con Aurora è andato bene.\n\n## Decisioni\n\n- La prova parte lunedì\n- Un referente per parte\n\n## Prossimi passi\n\n1. Firmare l’accordo\n2. Ordinare le postazioni\n3. Mandare il calendario",
    ],
    guide: [
      "Piano per il lancio",
      "Qui scrivi come su una pagina. Digita **/** per inserire un blocco, o seleziona delle parole per cambiarle.\n\n## Prima\n\n- [x] Decidere la *data*\n- [ ] Rileggere i testi\n- [ ] Provare la pagina sul telefono\n\n## Chi fa che cosa\n\n| Che cosa | Chi | Entro |\n| --- | --- | --- |\n| Testi | Giulia | Lunedì |\n| Immagini | Studio | Mercoledì |\n| Prova | Tutti | Venerdì |\n\n> Un lancio è pronto quando chi arriva per la prima volta riesce a usarlo da solo.\n\n---\n\n## Domande aperte\n\n1. Chi risponde il primo giorno?\n2. ~~Serve una seconda prova?~~ No, una basta",
    ],
    contract: [
      "Accordo con Aurora",
      "Tra **Studio Atlas** e **Aurora**, entrambi inventati per questa demo.\n\n## 1. Oggetto\n\nStudio Atlas progetta e mantiene il portale clienti di Aurora.\n\n## 2. Durata\n\nDodici mesi. Ciascuna parte può recedere con trenta giorni di preavviso scritto.\n\n## 3. Prezzo\n\n1.200 euro al mese più IVA, da pagare entro trenta giorni.\n\n## 4. Firme\n\n| Per Studio Atlas | Per Aurora |\n| --- | --- |\n|   |   |\n\nApri questo file e scegli “Firma” per provare.",
    ],
    order: ["Ordine per l’ufficio", "Ordine n. 2031", "Fornitore:", "Data"],
    products: [
      "Monitor 27 pollici",
      "Sedia ergonomica",
      "Carta A4",
      "Licenza software di grafica",
    ],
    sums: ["Spedizione", "Sconto fedeltà", "Imponibile", "IVA 22%", "Totale"],
    events: ["Pranzo con il gruppo", "Revisione del portale", "Tempo per me"],
    meeting: "Allineamento con Giulia",
    tasks: [
      "Firmare l’accordo con Aurora",
      "Controllare l’ordine per l’ufficio",
    ],
    plan: {
      release: "Rilascio della nuova area clienti",
      design: "Progettare le schermate",
      logos: "Raccogliere i loghi",
      look: "Scegliere colori e caratteri",
      texts: "Scrivere i testi",
      trial: "Provarla con cinque clienti",
      steps: ["Pagina iniziale", "Accesso", "Ordini", "Fatture"],
    },
    first: [
      "Ciao! Sono Giulia, una collega simulata. In questa demo ti scrivo io, così puoi provare i messaggi. Rispondimi quando vuoi.",
      "Ho messo l’accordo con Aurora sulla tua scrivania in Documenti, dentro Clienti, Contratti. Me lo firmi?",
    ],
    project:
      "La nuova versione del portale è pronta da provare. Chi ha dieci minuti per guardarla?",
    idle: [
      "In Spese ci sono due ordini, già divisi in prodotti, spedizione e IVA. Quello di Officina Meccanica Verdi conserva il suo file Excel: aprilo da lì.",
      "Ricordati che oggi abbiamo una riunione. L’orario è accanto a Riunioni nel menu.",
      "Ho mandato avanti due attività. Se finisci le tue, la spunta nel menu diventa verde.",
      "Passa sopra un messaggio per rispondere, reagire o fissarlo. Con @ chiami qualcuno per nome.",
    ],
    parcel: {
      name: "Materiale per Aurora",
      text: [
        "Testi per la pagina iniziale",
        "Da dove partire\n\nUn portale che risponde prima che il cliente chieda.\n\n## Tre promesse\n\n- Ogni fattura in un posto solo\n- Assistenza entro un giorno\n- Nessuna password da ricordare",
      ],
      questions: [
        "Domande per il primo incontro",
        "1. Chi approva i testi?\n2. Quando arrivano i loghi?\n3. Quante persone lo provano per prime?",
      ],
      note: "Ecco il materiale per Aurora. Accettalo e arriva sulla tua scrivania.",
    },
    called:
      "Ho provato a chiamarti: con la cornetta in cima a una chat puoi chiamare anche me, e ti rispondo. La mia voce è registrata, ma la chiamata è vera.",
    busy: "Ora non riesco a rispondere: su questo computer manca il browser nascosto che mi dà la voce. Con un collega vero la chiamata partirebbe.",
    greeting:
      "Ciao, sono Giulia, la collega simulata. Se mi senti, l’audio funziona. Ora puoi provare il microfono, la videocamera e la condivisione dello schermo. Riaggancia quando vuoi.",
    taken: "Grazie per i file, li ho accettati. Sono sulla mia scrivania.",
    hello: "Ciao! Che bello sentirti. Come procede?",
    thanks: "Figurati! Scrivimi quando ti serve.",
    file: "Ricevuto. Trovi tutto in Documenti, nella cartella Clienti.",
    meeting_answer: "Sì, l’orario per me va bene. Ci vediamo lì.",
    question: "Bella domanda. Controllo e ti dico.",
    other: [
      "Perfetto, ci penso io.",
      "Ricevuto. Ti aggiorno entro stasera.",
      "Per me va benissimo!",
    ],
  },
  es: {
    folders: ["Clientes", "Contratos", "Pedidos", "Ideas"],
    note: [
      "Notas de la primera reunión",
      "La primera reunión con Aurora fue bien.\n\n## Decisiones\n\n- La prueba empieza el lunes\n- Un contacto por cada parte\n\n## Próximos pasos\n\n1. Firmar el acuerdo\n2. Pedir los puestos de trabajo\n3. Enviar el calendario",
    ],
    guide: [
      "Plan para el lanzamiento",
      "Aquí escribes como en una página. Escribe **/** para insertar un bloque, o selecciona palabras para cambiarlas.\n\n## Antes\n\n- [x] Decidir la *fecha*\n- [ ] Releer los textos\n- [ ] Probar la página en el teléfono\n\n## Quién hace qué\n\n| Qué | Quién | Para |\n| --- | --- | --- |\n| Textos | Giulia | Lunes |\n| Imágenes | Studio | Miércoles |\n| Prueba | Todos | Viernes |\n\n> Un lanzamiento está listo cuando alguien nuevo puede usarlo sin ayuda.\n\n---\n\n## Preguntas abiertas\n\n1. ¿Quién responde el primer día?\n2. ~~¿Hace falta otra prueba?~~ No, con una basta",
    ],
    contract: [
      "Acuerdo con Aurora",
      "Entre **Studio Atlas** y **Aurora**, ambos inventados para esta demostración.\n\n## 1. Objeto\n\nStudio Atlas diseña y mantiene el portal de clientes de Aurora.\n\n## 2. Duración\n\nDoce meses. Cada parte puede retirarse con treinta días de aviso por escrito.\n\n## 3. Precio\n\n1.200 euros al mes más IVA, a pagar en treinta días.\n\n## 4. Firmas\n\n| Por Studio Atlas | Por Aurora |\n| --- | --- |\n|   |   |\n\nAbre este archivo y elige “Firmar” para probarlo.",
    ],
    order: ["Pedido para la oficina", "Pedido n.º 2031", "Proveedor:", "Fecha"],
    products: [
      "Monitor de 27 pulgadas",
      "Silla ergonómica",
      "Papel A4",
      "Licencia de software de diseño",
    ],
    sums: ["Envío", "Descuento", "Base imponible", "IVA 22%", "Total"],
    events: ["Comida con el equipo", "Revisión del portal", "Tiempo para mí"],
    meeting: "Puesta al día con Giulia",
    tasks: ["Firmar el acuerdo con Aurora", "Revisar el pedido de la oficina"],
    plan: {
      release: "Lanzamiento de la nueva área de clientes",
      design: "Diseñar las pantallas",
      logos: "Reunir los logotipos",
      look: "Elegir colores y tipografías",
      texts: "Escribir los textos",
      trial: "Probarla con cinco clientes",
      steps: ["Página de inicio", "Acceso", "Pedidos", "Facturas"],
    },
    first: [
      "¡Hola! Soy Giulia, una colega simulada. En esta demostración te escribo yo para que pruebes los mensajes. Respóndeme cuando quieras.",
      "He dejado el acuerdo con Aurora en tu escritorio de Documentos, en Clientes, Contratos. ¿Me lo firmas?",
    ],
    project:
      "La nueva versión del portal está lista para probar. ¿Quién tiene diez minutos para mirarla?",
    idle: [
      "En Gastos hay dos pedidos, ya divididos en productos, envío e IVA. El de Officina Meccanica Verdi conserva su archivo de Excel: ábrelo desde ahí.",
      "Recuerda que hoy tenemos una reunión. La hora está junto a Reuniones en el menú.",
      "He avanzado dos tareas. Si terminas las tuyas, la marca del menú se pone verde.",
      "Pasa por encima de un mensaje para responder, reaccionar o fijarlo. Con @ llamas a alguien por su nombre.",
    ],
    parcel: {
      name: "Material para Aurora",
      text: [
        "Textos para la página de inicio",
        "Por dónde empezar\n\nUn portal que responde antes de que el cliente pregunte.\n\n## Tres promesas\n\n- Todas las facturas en un solo lugar\n- Ayuda en un día\n- Ninguna contraseña que recordar",
      ],
      questions: [
        "Preguntas para la primera reunión",
        "1. ¿Quién aprueba los textos?\n2. ¿Cuándo llegan los logotipos?\n3. ¿Cuántas personas lo prueban primero?",
      ],
      note: "Aquí tienes el material para Aurora. Acéptalo y llega a tu escritorio.",
    },
    called:
      "He intentado llamarte: con el teléfono de la parte superior de un chat también puedes llamarme, y te contesto. Mi voz está grabada, pero la llamada es real.",
    busy: "Ahora no puedo contestar: en este ordenador falta el navegador oculto que me da la voz. Con un compañero real la llamada empezaría.",
    greeting:
      "Hola, soy Giulia, la compañera simulada. Si me oyes, el sonido funciona. Ahora puedes probar el micrófono, la cámara y compartir la pantalla. Cuelga cuando quieras.",
    taken: "Gracias por los archivos, los he aceptado. Están en mi escritorio.",
    hello: "¡Hola! Qué bien leerte. ¿Cómo va todo?",
    thanks: "¡De nada! Escríbeme cuando lo necesites.",
    file: "Recibido. Lo tienes todo en Documentos, en la carpeta Clientes.",
    meeting_answer: "Sí, la hora me va bien. Nos vemos allí.",
    question: "Buena pregunta. Lo miro y te digo.",
    other: [
      "Perfecto, me encargo yo.",
      "Entendido. Te cuento esta tarde.",
      "¡Me parece muy bien!",
    ],
  },
  fr: {
    folders: ["Clients", "Contrats", "Commandes", "Idées"],
    note: [
      "Notes de la première réunion",
      "La première réunion avec Aurora s’est bien passée.\n\n## Décisions\n\n- L’essai commence lundi\n- Un contact de chaque côté\n\n## Prochaines étapes\n\n1. Signer l’accord\n2. Commander les postes de travail\n3. Envoyer le calendrier",
    ],
    guide: [
      "Plan du lancement",
      "Écrivez ici comme sur une page. Tapez **/** pour insérer un bloc, ou sélectionnez des mots pour les modifier.\n\n## Avant\n\n- [x] Choisir la *date*\n- [ ] Relire les textes\n- [ ] Essayer la page sur un téléphone\n\n## Qui fait quoi\n\n| Quoi | Qui | Pour |\n| --- | --- | --- |\n| Textes | Giulia | Lundi |\n| Images | Studio | Mercredi |\n| Essai | Tout le monde | Vendredi |\n\n> Un lancement est prêt quand une personne nouvelle s’en sert sans aide.\n\n---\n\n## Questions ouvertes\n\n1. Qui répond le premier jour ?\n2. ~~Faut-il un second essai ?~~ Non, un seul suffit",
    ],
    contract: [
      "Accord avec Aurora",
      "Entre **Studio Atlas** et **Aurora**, tous deux inventés pour cette démonstration.\n\n## 1. Objet\n\nStudio Atlas conçoit et entretient le portail client d’Aurora.\n\n## 2. Durée\n\nDouze mois. Chaque partie peut se retirer avec un préavis écrit de trente jours.\n\n## 3. Prix\n\n1 200 euros par mois plus TVA, à payer sous trente jours.\n\n## 4. Signatures\n\n| Pour Studio Atlas | Pour Aurora |\n| --- | --- |\n|   |   |\n\nOuvrez ce fichier et choisissez « Signer » pour essayer.",
    ],
    order: [
      "Commande pour le bureau",
      "Commande n° 2031",
      "Fournisseur :",
      "Date",
    ],
    products: [
      "Écran 27 pouces",
      "Chaise ergonomique",
      "Papier A4",
      "Licence logiciel de graphisme",
    ],
    sums: ["Livraison", "Remise fidélité", "Sous-total", "TVA 22%", "Total"],
    events: ["Déjeuner avec l’équipe", "Revue du portail", "Temps pour moi"],
    meeting: "Point avec Giulia",
    tasks: ["Signer l’accord avec Aurora", "Vérifier la commande du bureau"],
    plan: {
      release: "Lancement du nouvel espace client",
      design: "Concevoir les écrans",
      logos: "Rassembler les logos",
      look: "Choisir les couleurs et les polices",
      texts: "Rédiger les textes",
      trial: "L’essayer avec cinq clients",
      steps: ["Page d’accueil", "Connexion", "Commandes", "Factures"],
    },
    first: [
      "Bonjour ! Je suis Giulia, une collègue simulée. Dans cette démonstration je vous écris pour que vous puissiez essayer les messages. Répondez quand vous voulez.",
      "J’ai mis l’accord avec Aurora sur votre bureau dans Documents, sous Clients, Contrats. Vous pouvez le signer ?",
    ],
    project:
      "La nouvelle version du portail est prête à essayer. Qui a dix minutes pour la regarder ?",
    idle: [
      "Deux commandes sont dans Dépenses, déjà réparties en produits, livraison et TVA. Celle d’Officina Meccanica Verdi garde son fichier Excel : ouvrez-le de là.",
      "N’oubliez pas notre réunion d’aujourd’hui. L’heure est à côté de Réunions dans le menu.",
      "J’ai fait avancer deux tâches. Si vous terminez les vôtres, la coche du menu devient verte.",
      "Passez sur un message pour y répondre, réagir ou l’épingler. Avec @, vous appelez quelqu’un par son nom.",
    ],
    parcel: {
      name: "Documents pour Aurora",
      text: [
        "Textes pour la page d’accueil",
        "Par où commencer\n\nUn portail qui répond avant que le client ne demande.\n\n## Trois promesses\n\n- Toutes les factures au même endroit\n- De l’aide en un jour\n- Aucun mot de passe à retenir",
      ],
      questions: [
        "Questions pour la première réunion",
        "1. Qui valide les textes ?\n2. Quand arrivent les logos ?\n3. Combien de personnes l’essaient d’abord ?",
      ],
      note: "Voici les documents pour Aurora. Acceptez-les et ils arrivent sur votre bureau.",
    },
    called:
      "J’ai essayé de vous appeler : avec le combiné en haut d’une discussion, vous pouvez aussi m’appeler, et je réponds. Ma voix est enregistrée, mais l’appel est réel.",
    busy: "Je ne peux pas répondre maintenant : il manque sur cet ordinateur le navigateur caché qui me donne une voix. Avec un vrai collègue, l’appel commencerait.",
    greeting:
      "Bonjour, ici Giulia, la collègue simulée. Si vous m’entendez, le son fonctionne. Vous pouvez maintenant essayer le micro, la caméra et le partage d’écran. Raccrochez quand vous voulez.",
    taken:
      "Merci pour les fichiers, je les ai acceptés. Ils sont sur mon bureau.",
    hello: "Bonjour ! Contente de vous lire. Comment ça avance ?",
    thanks: "Je vous en prie ! Écrivez quand vous voulez.",
    file: "Bien reçu. Tout est dans Documents, dans le dossier Clients.",
    meeting_answer: "Oui, l’heure me convient. À tout à l’heure.",
    question: "Bonne question. Je vérifie et je vous dis.",
    other: [
      "Parfait, je m’en occupe.",
      "Compris. Je vous tiens au courant ce soir.",
      "Ça me va très bien !",
    ],
  },
  de: {
    folders: ["Kunden", "Verträge", "Bestellungen", "Ideen"],
    note: [
      "Notizen vom ersten Treffen",
      "Das erste Treffen mit Aurora lief gut.\n\n## Entscheidungen\n\n- Der Test beginnt am Montag\n- Ein Kontakt auf jeder Seite\n\n## Nächste Schritte\n\n1. Die Vereinbarung unterschreiben\n2. Die Arbeitsplätze bestellen\n3. Den Kalender schicken",
    ],
    guide: [
      "Plan für den Start",
      "Hier schreibst du wie auf einer Seite. Tippe **/**, um einen Block einzufügen, oder markiere Wörter, um sie zu ändern.\n\n## Vorher\n\n- [x] Das *Datum* festlegen\n- [ ] Die Texte noch einmal lesen\n- [ ] Die Seite am Telefon testen\n\n## Wer macht was\n\n| Was | Wer | Bis |\n| --- | --- | --- |\n| Texte | Giulia | Montag |\n| Bilder | Studio | Mittwoch |\n| Test | Alle | Freitag |\n\n> Ein Start ist bereit, wenn ihn jemand Neues ohne Hilfe nutzen kann.\n\n---\n\n## Offene Fragen\n\n1. Wer antwortet am ersten Tag?\n2. ~~Brauchen wir einen zweiten Test?~~ Nein, einer reicht",
    ],
    contract: [
      "Vereinbarung mit Aurora",
      "Zwischen **Studio Atlas** und **Aurora**, beide für diese Demo erfunden.\n\n## 1. Gegenstand\n\nStudio Atlas entwirft und pflegt das Kundenportal von Aurora.\n\n## 2. Dauer\n\nZwölf Monate. Jede Seite kann mit dreißig Tagen Frist schriftlich kündigen.\n\n## 3. Preis\n\n1.200 Euro im Monat zuzüglich MwSt., zahlbar in dreißig Tagen.\n\n## 4. Unterschriften\n\n| Für Studio Atlas | Für Aurora |\n| --- | --- |\n|   |   |\n\nÖffne diese Datei und wähle „Unterschreiben“, um es zu testen.",
    ],
    order: [
      "Bestellung fürs Büro",
      "Bestellung Nr. 2031",
      "Lieferant:",
      "Datum",
    ],
    products: [
      "27-Zoll-Bildschirm",
      "Ergonomischer Stuhl",
      "Papier A4",
      "Lizenz für Grafiksoftware",
    ],
    sums: ["Versand", "Rabatt", "Zwischensumme", "MwSt. 22%", "Gesamt"],
    events: ["Mittagessen im Team", "Prüfung des Portals", "Zeit für mich"],
    meeting: "Abstimmung mit Giulia",
    tasks: [
      "Die Vereinbarung mit Aurora unterschreiben",
      "Die Bürobestellung prüfen",
    ],
    plan: {
      release: "Start des neuen Kundenbereichs",
      design: "Die Ansichten entwerfen",
      logos: "Die Logos sammeln",
      look: "Farben und Schriften wählen",
      texts: "Die Texte schreiben",
      trial: "Mit fünf Kunden testen",
      steps: ["Startseite", "Anmeldung", "Bestellungen", "Rechnungen"],
    },
    first: [
      "Hallo! Ich bin Giulia, eine simulierte Kollegin. In dieser Demo schreibe ich dir, damit du die Nachrichten testen kannst. Antworte, wann du willst.",
      "Die Vereinbarung mit Aurora liegt auf deinem Schreibtisch in Dokumente, unter Kunden, Verträge. Unterschreibst du sie?",
    ],
    project:
      "Die neue Version des Portals ist zum Testen bereit. Wer hat zehn Minuten Zeit dafür?",
    idle: [
      "In den Ausgaben stehen zwei Bestellungen, schon nach Produkten, Versand und MwSt. getrennt. Die von Officina Meccanica Verdi behält ihre Excel-Datei: Öffne sie von dort.",
      "Denk daran, dass wir heute ein Treffen haben. Die Uhrzeit steht im Menü neben Treffen.",
      "Ich habe zwei Aufgaben vorangebracht. Wenn du deine beendest, wird das Häkchen im Menü grün.",
      "Zeig auf eine Nachricht, um zu antworten, zu reagieren oder sie anzuheften. Mit @ rufst du jemanden beim Namen.",
    ],
    parcel: {
      name: "Material für Aurora",
      text: [
        "Texte für die Startseite",
        "Womit wir anfangen\n\nEin Portal, das antwortet, bevor der Kunde fragt.\n\n## Drei Versprechen\n\n- Alle Rechnungen an einem Ort\n- Hilfe innerhalb eines Tages\n- Kein Passwort zum Merken",
      ],
      questions: [
        "Fragen für das erste Treffen",
        "1. Wer gibt die Texte frei?\n2. Wann kommen die Logos?\n3. Wie viele Personen testen zuerst?",
      ],
      note: "Hier ist das Material für Aurora. Nimm es an, dann liegt es auf deinem Schreibtisch.",
    },
    called:
      "Ich habe versucht, dich anzurufen: Mit dem Hörer oben in einem Chat kannst du auch mich anrufen, und ich gehe ran. Meine Stimme ist aufgenommen, aber der Anruf ist echt.",
    busy: "Ich kann gerade nicht rangehen: Auf diesem Computer fehlt der versteckte Browser, der mir eine Stimme gibt. Mit echten Kollegen würde das Gespräch beginnen.",
    greeting:
      "Hallo, hier ist Giulia, die simulierte Kollegin. Wenn du mich hörst, funktioniert der Ton. Jetzt kannst du das Mikrofon, die Kamera und die Bildschirmfreigabe ausprobieren. Leg auf, wann du willst.",
    taken:
      "Danke für die Dateien, ich habe sie angenommen. Sie liegen auf meinem Schreibtisch.",
    hello: "Hallo! Schön, von dir zu hören. Wie läuft es?",
    thanks: "Gern! Schreib, wann immer du etwas brauchst.",
    file: "Angekommen. Du findest alles in Dokumente, im Ordner Kunden.",
    meeting_answer: "Ja, die Zeit passt mir. Bis dann.",
    question: "Gute Frage. Ich schaue nach und sage dir Bescheid.",
    other: [
      "Perfekt, ich kümmere mich darum.",
      "Verstanden. Ich melde mich heute Abend.",
      "Das passt für mich!",
    ],
  },
};

/** An order whose sums hold, as rows of a spreadsheet. */
export function orderRows(language, day) {
  const { order, products, sums } = words[language];
  const amounts = [749.7, 360, 43.5, 118];
  const prices = [249.9, 180, 4.35, 59];
  const net = 1246.2;
  return [
    [order[1]],
    [order[2], "Officina Verdi"],
    [order[3], new Date(day + "T00:00:00Z")],
    [],
    tables[language],
    ...products.map((name, at) => [
      ["M27", "S10", "C05", "L02"][at],
      name,
      [3, 2, 10, 2][at],
      prices[at],
      { formula: `C${at + 6}*D${at + 6}`, value: amounts[at] },
    ]),
    [null, sums[0], null, null, 25],
    [null, sums[1], null, null, -50],
    [null, sums[2], null, null, { formula: "SUM(E6:E11)", value: net }],
    [null, sums[3], null, null, { formula: "E12*0.22", value: 274.16 }],
    [null, sums[4], null, null, { formula: "E12+E13", value: 1520.36 }],
  ];
}

const asks = [
  ["thanks", /\b(grazie|thank|gracias|merci|danke)/i],
  [
    "file",
    /(file|document|contratt|contract|contrat|firm|sign|unterschr|pdf)/i,
  ],
  [
    "meeting_answer",
    /(riunion|meeting|reunión|reunion|réunion|treffen|chiamata|call|orario)/i,
  ],
  ["hello", /^\W*(ciao|hey|hi\b|hello|hola|salut|bonjour|hallo|buongiorno)/i],
  ["question", /\?/],
];
export function answerTo(text, language, turn, files = true) {
  const own = words[language];
  const found = asks.find(
    ([kind, pattern]) => (files || kind !== "file") && pattern.test(text),
  );
  return found ? own[found[0]] : own.other[turn % own.other.length];
}
