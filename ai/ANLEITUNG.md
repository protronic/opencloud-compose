# KI-Assistent in OpenCloud: Anleitung

Diese Anleitung ist für alle, die in OpenCloud Dokumente schreiben und dabei
den KI-Assistenten nutzen. Sie beschreibt den Assistenten im Typst-Editor und
in Euro Office. Für den Betrieb des Servers gibt es eine eigene Seite:
[README.md](README.md).

## Das Wichtigste

- Der Assistent arbeitet mit Modellen, die bei Mistral laufen, einem Anbieter
  aus der EU. Was Sie an den Assistenten senden, verlässt unseren Server und
  geht an Mistral.
- Der Assistent ist für Dokumente gedacht, die zur Veröffentlichung bestimmt
  sind. Senden Sie nichts, was das Haus nicht verlassen darf.
- Der Assistent macht Vorschläge. Für den Inhalt des Dokuments bleiben Sie
  verantwortlich: Prüfen Sie Zahlen, Normen, Sicherheitshinweise und Quellen.
- Im Typst-Editor sehen Sie vor dem Senden genau, was hinausgeht. In Euro
  Office gibt es diese Vorschau nicht.

## Typst-Editor

Der Assistent öffnet sich über den Knopf „Assistent“ in der Werkzeugleiste. Er
ist nur im Bearbeiten-Modus da und nicht bei schreibgeschützten Dokumenten.

### Was er kann

- Die Auswahl oder den Abschnitt an der Schreibmarke umformulieren, kürzen,
  korrigieren oder übersetzen.
- Inhalt aus anderen Dokumenten (Word, PDF, Markdown, LaTeX, HTML) in Typst
  umwandeln.
- Tabelle, Formel, Gliederung oder Vorlage aus einer Beschreibung erzeugen.
- Fehler beheben; die Meldungen des Compilers gehen dabei mit.
- Für Arbeitsanweisungen: Stichpunkte ausformulieren, einheitlich formulieren,
  einen Sicherheitshinweis vorschlagen.
- Eine freie Anweisung über das Eingabefeld.
- „Datei in dieses Dokument übertragen …“: Der Inhalt einer Datei aus
  OpenCloud ersetzt den Beispielinhalt einer Vorlage.

Bietet der Server mehrere Modelle an, wählen Sie im Feld „Modell“. Der Browser
merkt sich die Wahl.

### Vor dem Senden: „Anfrage prüfen“

Jede Aktion öffnet zuerst den Dialog „Anfrage prüfen“. Er zeigt:

- wohin die Daten gehen und welches Modell antwortet,
- die Anweisung und die Dokumentart mit ihrem Text,
- den Ausschnitt des Dokuments, der mitgeht (Auswahl, Abschnitt, ganzes
  Dokument oder nichts),
- Bilder des Ausschnitts und gewählte Dateien, jeweils einzeln abwählbar,
- die Anfrage im Wortlaut und ihren Umfang.

Die Texte sind im Dialog änderbar. Gesendet wird erst mit „Senden“ und genau
das, was der Dialog zeigt. „Abbrechen“ sendet nichts.

Zwei Knöpfe im Dialog senden sofort, also schon vor „Senden“:

- **„Text auslesen (sendet die Datei an Mistral)“** schickt die gewählte Datei
  (PDF oder Bild) an Mistrals Dokumentendienst. Der ausgelesene Text steht
  danach änderbar im Dialog.
- **„Recherchieren“** schickt nur die Suchanfrage an Mistral (siehe
  „Websuche“).

### Was nach dem Senden geschieht

Die Antwort erscheint fortlaufend; „Abbrechen“ beendet sie. Ein Vorschlag für
das Dokument wird als Vorher-Nachher-Ansicht gezeigt. Sie entscheiden:
„Übernehmen“, „Bearbeiten“, „Verwerfen“ oder „Nachbessern“. Ein übernommener
Vorschlag lässt sich mit „Rückgängig“ zurücknehmen. Der Assistent sendet nie
von selbst etwas nach.

Das „Protokoll dieser Sitzung“ in der Seitenleiste führt jede gesendete
Anfrage mit Zeit und Wortlaut. Es endet mit dem Schließen des Editors.

### Dokumentart und Umgang mit Dateien (Skills)

Ein Skill ist das Fachwissen für eine wiederkehrende Aufgabe, etwa die
Gepflogenheiten einer Prüfanweisung. Im Typst-Editor wählen Sie ihn selbst:

- **Dokumentart:** Arbeitsanweisung, Montageanleitung, Prüfanweisung,
  Elektronik-Dokumentation, Bedienungsanleitung, Präsentation oder ohne
  Angabe.
- **Umgang mit den Dateien** (sobald eine Datei gewählt ist): „Formatierung
  erhalten“, „Verbessern“, „Nur Text“ oder „Ohne Vorgabe“.

Der Text der Wahl geht als eigener Absatz mit, steht im Prüfdialog und ist
dort für diese eine Anfrage änderbar.

### Dateien als Kontext

Im Prüfdialog fügt „Datei aus OpenCloud hinzufügen …“ eine Datei hinzu.

| Datei | Wie sie mitgeht |
|---|---|
| Textdateien (`txt`, `md`, `tex`, `html`, `csv` und ähnliche, bis 1 MB) | im Wortlaut, änderbar |
| Word und OpenDocument (`docx`, `odt`, bis 8 MB) | als Text, änderbar; Bilder und Formatierung fallen weg |
| Bilder und PDF (bis 8 MB) | als Anhang, oder nach „Text auslesen“ als Text |
| `doc`, `xlsx`, `pptx`, `ods`, `odp` | nicht lesbar: vorher als PDF speichern |

Nicht jedes Modell liest ein PDF als Anhang. „Text auslesen“ ist der sichere
Weg.

### Websuche

Im Prüfdialog gibt es neben „Datei“ den Tab „Web“ mit einem Feld für die
Suchanfrage und dem Knopf „Recherchieren“.

- Zur Recherche geht nur die Suchanfrage, nicht der Ausschnitt, nicht die
  Dateien und nicht die Anweisung.
- Das Ergebnis kommt als Text mit Quellen in den Dialog, ist änderbar und geht
  nur angekreuzt mit „Senden“ an das Modell.
- Nennt das Ergebnis Bilder, legt ein Knopf sie in den Ordner `bilder/` neben
  das Dokument. Nicht jede Adresse führt zu einem Bild. Die Nutzungsrechte
  eines Bildes aus dem Internet prüfen Sie bei der Quelle.
- Prüfen Sie die Quellen, bevor Sie Angaben daraus übernehmen.

## Euro Office

Der Assistent steht im Reiter „KI“ in Textdokumenten, Tabellen und
Präsentationen. Er ist für alle Benutzer eingeschaltet. Einstellen lässt sich
nichts; das Modell legt der Server fest.

### Was er kann

- Chat zum Dokument
- Zusammenfassen
- Übersetzen
- Textanalyse
- Bildverständnis und Texterkennung: Bild ins Dokument einfügen, markieren,
  dann im Kontextmenü (Rechtsklick) den KI-Eintrag für Bilder wählen.

Der Chat nimmt nur Text an. Bilder lassen sich dort nicht einfügen.

### Was vor dem Senden zu sehen ist

Euro Office zeigt vor dem Senden keinen Prüfdialog. Die Anfrage geht sofort
hinaus, mit dem, was die gewählte Funktion braucht. Im Chat kann der Assistent
auch selbst Inhalte des Dokuments lesen, etwa Zellen einer Tabelle; er zeigt
das als Hinweis an („Zellen … gelesen“, mit „Details“).

Gehen Sie deshalb davon aus, dass der Inhalt des geöffneten Dokuments an
Mistral gehen kann, sobald Sie den Assistenten benutzen.

### Änderungen am Dokument

Der Assistent kann das Dokument selbst ändern, etwa eine Formel in eine Zelle
schreiben. Er meldet das („Die KI hat das Dokument geändert.“). Mit Strg+Z
nehmen Sie die Änderung zurück.

Das Plugin kennzeichnet Inhalte der KI und zeichnet Änderungen als
nachverfolgte Änderungen auf. Wie das im Einzelnen aussieht und wie Sie damit
umgehen sollen, ist noch nicht beschrieben (siehe „Offene Punkte“).

### Skills

In Euro Office wählen Sie keinen Skill. Das Modell bekommt mit jeder Anfrage
die Liste der Skills (Name und Beschreibung) und lädt selbst den passenden.
Sie helfen ihm, wenn Sie die Art des Dokuments nennen, zum Beispiel „Schreibe
das als Prüfanweisung mit Protokoll“.

Für Euro Office gibt es zurzeit: Arbeitsanweisung, Montageanleitung,
Prüfanweisung, Elektronik-Dokumentation und Bedienungsanleitung.

### Websuche

Ist die Suche auf dem Server eingerichtet, sucht das Modell selbst im
Internet, wenn es eine Frage nicht aus dem Dokument beantworten kann. Sie
lösen das nicht eigens aus. Bitten Sie in Ihrer Frage um Quellen, und prüfen
Sie sie.

## Was zu Mistral geht und was nicht

| | Geht an Mistral |
|---|---|
| Typst-Editor: Anfrage | genau das, was „Anfrage prüfen“ zeigt, nach „Senden“ |
| Typst-Editor: „Text auslesen“ | die gewählte Datei, beim Klick |
| Typst-Editor: „Recherchieren“ | nur die Suchanfrage, beim Klick |
| Euro Office | die Anfrage und die Inhalte des Dokuments, die die Funktion braucht oder der Assistent liest |
| Euro Office: Websuche | die Treffer der Suche, zusammen mit der Anfrage |

Nicht an Mistral gehen:

- Dokumente, in denen Sie den Assistenten nicht benutzen. Es gibt keine
  Übertragung im Hintergrund und keine Vervollständigung beim Tippen.
- Ihr Name und Ihr Kennwort. Der Server meldet sich bei Mistral mit einem
  eigenen Schlüssel an, der nie in Ihrem Browser liegt.

Bei der Websuche in Euro Office wählt das Modell die Suchbegriffe. Sie gehen
von unserem Server an Suchmaschinen im Internet, ohne Ihren Namen.

Der Server speichert keine Anfragen und keine Antworten. Er zählt nur, wie
viele Anfragen, Seiten und Suchen es gab.

## Neue Skills und Änderungen

Fehlt ein Skill oder passt ein vorhandener nicht, melden Sie das als Issue im
Repository `opencloud-compose`. Beschreiben Sie die Aufgabe, für welche
Dokumente der Skill gelten soll und, wenn möglich, ein gutes Beispiel. Wer
sich mit dem Repository auskennt, kann den Skill auch gleich als Pull Request
einreichen (`config/skills/`, das Format steht dort in der `README.md`). Jede
Änderung prüft ein Mensch, bevor sie gilt.

Fehler des Assistenten melden Sie auf demselben Weg, ohne vertrauliche Inhalte
im Issue.

## Offene Punkte

- **Kennzeichnung und nachverfolgte Änderungen in Euro Office:** Die Abnahme
  hat entschieden, dass beides zum Arbeitsablauf passt. Wie die Kennzeichnung
  aussieht und ob nachverfolgte Änderungen vor der Freigabe anzunehmen sind,
  ist noch festzulegen und hier nachzutragen.
- **Bildverständnis und Texterkennung in Euro Office:** Der Weg über das
  Kontextmenü stammt aus dem Quelltext des Plugins. Die genauen Namen der
  Menüeinträge sind im Browser nachzusehen und hier nachzutragen.
- **Skill-Liste im Typst-Editor:** Die Auswahl heißt dort „Dokumentart“ und
  „Umgang mit den Dateien“. Ob der ausgelieferte Editor die Liste schon vom
  Server holt, ist zu prüfen; neue Skills erscheinen erst dann von selbst.
- **Wie lange Mistral Inhalte aufbewahrt** und wo sie verarbeitet werden,
  regelt der Vertrag mit Mistral. Die Einstellungen im Konto (keine
  Aufbewahrung, Verarbeitung in der EU) sind noch nicht abgeschlossen.
- **Bilder in den Chat von Euro Office einfügen** geht nicht. Das kann nur
  der Hersteller des Plugins ändern.
