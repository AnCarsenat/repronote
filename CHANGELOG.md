# Nouveautés de repronote

Ce fichier est affiché dans l'application quand une nouvelle version sort
(fenêtre « Nouvelle version ») et sert de notes de version sur GitHub.
Une section par version, la plus récente en haut, écrite pour les élèves :
ce qui change pour eux, en phrases courtes. Les titres de version
(`## 0.6.0`) sont lus par `scripts/release-notes.mjs`.

## 0.6.0

### Nouveautés

- Quand une nouvelle version sort, une fenêtre montre ce qui change, avec un grand bouton pour mettre à jour.
- Linux : l'AppImage s'ajoute toute seule au menu des applications.

### Corrections

- Fini les « session expirée » à répétition : repronote se reconnecte tout seul après une mise en veille ou un changement de Wi-Fi, au lieu de s'arrêter.
- Quand Pronote refuse la session, la connexion est refaite automatiquement (jusqu'à trois essais).
- Si la reconnexion automatique n'est pas possible, le bandeau propose « Se reconnecter ».
- La recherche d'adresse e-mail ne bloque plus la synchronisation.
- Notes : l'écart avec la moyenne de la classe est donné sur le barème du devoir (par exemple sur 10), plus toujours sur 20.
- Graphiques : les infobulles s'affichent correctement (plus de « null »).
- Linux : une AppImage installée dans un dossier système indique la commande à lancer une fois pour les mises à jour.

## 0.5.0

### Nouveautés

- Mises à jour automatiques sur tous les systèmes (Windows, macOS, Linux, Android, serveur) : repronote télécharge la nouvelle version, vérifie qu'elle vient bien de GitHub, l'installe et garde vos données.
- Recherche rapide d'une adresse e-mail d'un professeur ou du personnel (Mes données), par nom ou prénom.

### Corrections

- Fonctionne sur les réseaux des lycées qui inspectent les connexions (certificats du système).

## 0.4.0

### Nouveautés

- Version macOS.

### Corrections

- Corrections de sécurité et de fiabilité.
- Android : l'application est maintenant toujours signée avec la même clé (désinstallez une fois les versions 0.3.0 et plus anciennes).
