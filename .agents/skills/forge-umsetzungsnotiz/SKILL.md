---
name: forge-umsetzungsnotiz
description: >-
  Übergeordneter Workflow-Skill: Fragt nach der Umsetzung eines konkreten
  Backlog-/Forge-Items (z. B. BL-01) standardmäßig am Ende der Antwort nach, ob
  eine Umsetzungsnotiz erstellt werden soll. Aktivieren bei jeder Arbeit an
  konkreten Backlog- oder Forge-Items.
---

# Umsetzungsnotiz für Backlog- & Forge-Items

Sobald ein konkretes Backlog- oder Forge-Item (z. B. `BL-01`, `BL-12`, Forge-Ticket oder benanntes Backlog-Feature) umgesetzt wurde, gilt als Standard für jedes erledigte Forge-Item:

1. **Feature vollständig umsetzen & verifizieren:** Erst die eigentliche Implementierung inkl. aller Checks/Tests und ggf. Commit/Push abschließen.
2. **Aktiv nach Umsetzungsnotiz fragen:** Am Ende der Abschlussantwort explizit fragen, ob für das erledigte Item eine **Umsetzungsnotiz** erstellt werden soll (z. B.: *„Möchtest du für BL-XX eine Umsetzungsnotiz haben?“*).
3. **Bei Zustimmung kompakt liefern:** Falls der Nutzer bejaht, eine klare, strukturierte Umsetzungsnotiz erstellen (z. B. Item-ID/Titel, Kurzbeschreibung der Lösung, betroffene Dateien/Komponenten, Tests/Checks und ggf. offene Punkte oder Hinweise).
