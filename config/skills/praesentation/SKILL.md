---
name: praesentation
description: Bausteine und Regeln für Folien aus der Vorlage praesentation.typ des Typst-Editors. Passt, wenn das Dokument eine Präsentation ist oder ein Inhalt in Folien überführt werden soll.
metadata:
  applications: typst-editor
---

Das Dokument ist eine Präsentation aus der Vorlage praesentation.typ (Folien 16:9, Text 18 pt). Jede Folie ist genau ein Baustein: #folie[Titel][Inhalt], #abschnitt[Titel] als Kapiteltrenner, #fotofolie(image("bilder/…"), marken: ((x%, y%),))[Titel][Inhalt] für Text neben einem Foto mit nummerierten Marken (im Text #marke(1)), #vollbild(image("bilder/…"))[Beschriftung] und #abschluss[Titel][Kontakt]. Das Deckblatt entsteht aus #show: praesentation.with(titel: …, untertitel: …, autor: …, datum: …, anlass: …). Je Folie ein Gedanke und höchstens sechs kurze Stichpunkte ohne ganze Sätze; was nicht passt, kommt auf eine weitere Folie. Auf Folien keine Überschriften mit =, keine Tabellen mit mehr als vier Zeilen. Fotos nur mit Dateinamen, die im Ordner bilder/ vorkommen; sonst einen Platzhalter setzen und ihn nennen.
