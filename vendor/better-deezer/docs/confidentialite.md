# Confidentialité

Better Deezer n'a ni serveur, ni compte, ni statistiques, ni télémétrie.

## Ce qui reste sur votre machine

Tout : vos réglages, les thèmes installés, la liste *Ne plus me recommander* et les sections d'accueil masquées sont dans le `localStorage` de deezer.com (clés qui commencent par `bd:`). Ils ne quittent jamais votre navigateur ni l'application Windows.

**Better Deezer Mix** (module activé par défaut) garde, dans l'IndexedDB de deezer.com (base `better-deezer-reco`) : un journal d'écoute (pour chaque titre joué : son identifiant Deezer, son titre, l'artiste, la durée, le temps écouté, s'il a été passé ou aimé, l'heure et le jour, d'où il a été lancé), un cache des réponses des API publiques ci-dessous, et ce que le moteur a appris (quelques nombres). Au premier lancement, si vous êtes connecté, il y importe vos titres favoris Deezer. Rien de tout cela n'est envoyé nulle part. *Réglages › Recommandations › Vos données* permet de l'exporter (JSON), de l'importer ou de tout effacer ; couper le *Journal d'écoute* arrête l'enregistrement.

## Les seules requêtes réseau de Better Deezer

| Quand | Vers | Ce qui est envoyé |
| --- | --- | --- |
| Vous ouvrez la vue **En écoute** (module activé, source des paroles *Deezer*, par défaut) | `auth.deezer.com`, `pipe.deezer.com` (les serveurs de Deezer) | Les mêmes requêtes que le bouton paroles de Deezer : un jeton de courte durée tiré de votre session Deezer (gardé 4 minutes en mémoire, jamais enregistré), puis l'identifiant du titre en cours pour obtenir ses paroles. Rien ne sort de chez Deezer. |
| Pareil, quand Deezer n'a pas les paroles du titre, ou avec la source *LRCLIB seul* | `lrclib.net` | Le titre, l'artiste et la durée du morceau en cours, pour trouver ses paroles. Pas de compte, pas de cookie (`credentials: "omit"`). Les résultats sont gardés pour la session. |
| Vous lancez un **Mix Better Deezer** (carte d'accueil, menu d'un titre, page d'artiste), et en arrière-plan pendant un mix pour préparer la suite | `api.deezer.com` (l'API publique de Deezer) | Des identifiants d'artistes et d'albums Deezer, et des noms d'artistes et de titres pour des recherches : artistes similaires, radios, titres phares, nouveautés. Pas de cookie, pas de jeton (`credentials: "omit"`). Réponses gardées en cache de 1 à 30 jours. |
| Pareil, au premier lancement, si vous êtes connecté (puis seulement si vous cliquez *Importer mes coups de cœur*) | `www.deezer.com` (`gw-light.php`, l'API de la page de Deezer, avec votre session) et `api.deezer.com/user/{id}/tracks` | Votre identifiant d'utilisateur, pour lire une fois vos titres favoris (la même requête que la page Coups de cœur de Deezer). |
| Vous lancez un mix *Pour toi* ou *Découverte* en étant connecté | `api.deezer.com` (API publique) | Votre identifiant Deezer, pour lire votre Flow et vos playlists (`/user/{id}/flow`, `/user/{id}/playlists` et `/playlist/{id}/tracks`, publics), utilisés comme candidats et pour voir quels artistes partagent vos playlists. Pas de cookie, pas de jeton. |
| Vous lancez un mix depuis un titre, ou un mix *Pour toi* après des coups de cœur récents | `www.deezer.com` (`gw-light.php`) | L'identifiant d'un titre, pour le « Mix inspiré par ce titre » de Deezer. |
| Vous ouvrez la **page d'un mix** en étant connecté | `www.deezer.com` (`gw-light.php`) | Rien d'autre que votre session : la liste de vos titres favoris, pour afficher les cœurs. |
| Vous cliquez sur un **cœur** dans la page d'un mix | `www.deezer.com` (`gw-light.php`) | L'identifiant du titre, pour l'ajouter à vos coups de cœur ou l'en retirer : la même requête que le cœur de Deezer. C'est la seule modification que Better Deezer fait sur votre compte, et seulement à ce clic. |

Les lectures gw-light sont en lecture seule par construction : le code n'accepte que `deezer.getUserData`, `favorite_song.getList`, `song.getSearchTrackMix` et `song.getFavoriteIds` et refuse toute autre méthode avant la moindre requête. Les deux écritures du cœur (`song.addFavorites`, `song.removeFavorites`) sont dans une liste à part, jamais utilisée automatiquement : elle refuse tout appel qui ne vient pas d'un vrai clic de votre part. Le jeton de page dont ces appels ont besoin (`checkForm`) reste au plus 4 minutes en mémoire, n'est jamais enregistré ni journalisé, et ne part que chez Deezer.
| Pareil, **seulement si vous activez ListenBrainz** (*Réglages › Recommandations › Sources*, coupé par défaut) | `musicbrainz.org`, `api.listenbrainz.org`, `labs.api.listenbrainz.org` (MetaBrainz, données libres) | Des noms d'artistes, des ISRC (de titres que vous avez écoutés), des identifiants MusicBrainz et des titres, pour trouver des artistes proches, des radios et des tags. Rien sur vous, pas de compte, pas d'historique. Réponses gardées en cache. Option coupée : aucune requête vers ces serveurs. |
| Vous ouvrez l'onglet **Thèmes** | `raw.githubusercontent.com` | Un simple téléchargement de `themes/index.json` (la liste de la Marketplace), une fois par session. |
| Vous installez un thème **depuis un lien** | le lien que vous avez saisi | Un simple téléchargement de ce fichier. |
| Vous lancez `better-deezer update` ou `status` (application Windows) | `api.github.com`, `github.com` | La demande de la dernière version et, pour `update`, le téléchargement de ses fichiers. Rien sur vous. |

Les couleurs des pochettes (teinte des en-têtes, accent selon la pochette) sont lues depuis le CDN d'images de Deezer, que la page charge déjà.

Coupez les modules *En écoute* et *Mix Better Deezer*, n'ouvrez jamais la Marketplace, et Better Deezer ne fait aucune requête.

Dans l'extension, un tout petit script (`page-bridge.js`) tourne dans la page de Deezer, parce que l'extension elle-même ne voit pas le lecteur de Deezer. Il sait faire trois choses : dire quel titre joue (identifiant, titre, artiste, album, durée, position), lancer une liste d'identifiants de titres, et en ajouter à la file. Il ne lit aucun jeton ni cookie. Deezer charge ces titres avec votre session, comme quand vous appuyez sur lecture. Better Deezer n'écrit rien sur votre compte Deezer (ni playlist, ni abonnement), sauf un coup de cœur quand vous cliquez sur le cœur de la page d'un mix.

## Un thème ne peut pas vous pister

Un thème, ce sont des données, pas du code : des couleurs, des tailles, des noms de polices et du CSS. Le CSS qui pourrait charger quoi que ce soit (`url()`, `@import`) ou exécuter du code est refusé à l'installation. Un thème ne voit pas votre compte et ne peut rien envoyer nulle part.

## L'application Windows

L'installation ajoute quelques lignes au fichier `app.asar` de Deezer. Elles exécutent `%LOCALAPPDATA%\BetterDeezer\better-deezer.user.js` dans les pages deezer.com de l'application. Elles n'ouvrent aucun port et ne font aucune requête ; le skin se comporte ensuite exactement comme dans le navigateur. Détails dans le [README](../README.fr.md#la-commande-better-deezer).
