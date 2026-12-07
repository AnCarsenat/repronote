# Nouveautés de repronote

Ce fichier est affiché dans l'application quand une nouvelle version sort
(fenêtre « Nouvelle version ») et sert de notes de version sur GitHub.
Une section par version, la plus récente en haut, écrite pour les élèves :
ce qui change pour eux, en phrases courtes. Les titres de version
(`## 0.6.0`) sont lus par `scripts/release-notes.mjs`.

## 0.9.0

### Nouveautés

- Nouvelle page « Amis » : créez un groupe d'amis ou de classe, invitez avec un code, et partagez votre emploi du temps, vos devoirs, vos évaluations ou vos notes (au choix, groupe par groupe). Tout se met à jour seul, même quand le repronote des autres est fermé, et c'est chiffré : seuls les membres du groupe peuvent lire.
- Dans un groupe de classe : les devoirs de tout le monde réunis, avec ceux qui manquent dans votre Pronote signalés.
- « Emploi du temps partagé » : vos amis des groupes y apparaissent tout seuls, toujours à jour.
- Le menu de la cantine devient une extension à installer (Plugins → Extensions officielles), avec un nouvel affichage : les jours de la semaine en un coup d'œil, déjeuner et dîner en onglets, les plats au choix, la légende des couleurs et une option pour mettre en avant les plats végétariens. Si vous aviez déjà le widget, il revient dès l'extension installée.

- Les onglets du haut sont tous sur une ligne, sans menu « Plus » : ils se resserrent, puis la ligne défile de côté (glisser sur téléphone, molette sur ordinateur).

### Corrections

- Un widget dont l'extension n'est pas (encore) chargée n'est plus effacé de l'accueil quand on déplace un autre widget.

## 0.8.0

### Nouveautés

- Nouveau widget « Menu de la cantine » : le menu du jour (déjeuner, dîner ou les deux) avec les labels végé, bio, fait maison, et des flèches pour voir les autres jours. Fonctionne avec canthoche.fr (Cité scolaire Hoche) et les autres sites Cant'Hoche.
- Réglages → Démarrage : le lancement automatique se choisit « à l'ouverture de session » ou « au démarrage de l'ordinateur » (serveur Linux), et l'application de bureau peut s'ouvrir avec la fenêtre réduite.

## 0.7.0

### Nouveautés

- Nouveau widget « Page web » : une page de votre choix sur l'accueil (agenda, vidéo YouTube, site de la classe…).
- Widget « Cours du jour » : les pauses entre les cours prennent de la place selon leur durée (une longue pause se voit tout de suite, la pause déjeuner est hachurée), un résumé de la journée, des flèches pour voir les autres jours, et un affichage compact.
- Réglages → Onglets : « Démarrer avec la session » lance repronote quand vous ouvrez votre session, pour recevoir les notifications sans y penser.
- Après une mise à jour, une fenêtre montre ce qui a changé. On la retrouve avec « Quoi de neuf ? » dans Réglages → À propos.
- Mes données : le vrai dossier où repronote garde vos données est affiché, avec un bouton pour copier son chemin.
- repronote garde un journal (`logs/repronote.log` dans son dossier de données) pour comprendre un problème de connexion après coup. Il reste sur votre appareil.

### Corrections

- Une connexion bloquée n'empêche plus la suivante : elle est abandonnée et une nouvelle repart.
- L'annuaire explique pourquoi il ne s'affiche pas (connexion à refaire, messagerie indisponible…).
- La page se met à jour plus vite juste après le démarrage.
- Les widgets installés depuis GitHub ne se rechargent plus toutes les minutes.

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
