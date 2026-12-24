#language:fr
Fonctionnalité: Panier
  Mots-clés avec apostrophe : « Etant donné qu' », « Lorsqu' », « Et qu' ».

  Scénario: Ajouter un produit
    Etant donné qu'un client est connecté
    Lorsqu'il ajoute 1 tasse
    Et qu'il ouvre le panier
    Alors il voit 1 produit

  Plan du scénario: Remise <code>
    Soit un panier de <total>
    Quand j'applique le code "<code>"
    Alors je paie <prix>
    Mais que le code est marqué comme utilisé

    Exemples:
      | total | code | prix |
      | 100   | TEN  | 90   |
