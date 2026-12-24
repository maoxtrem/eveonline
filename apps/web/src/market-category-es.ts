// Names originate in the English SDE. Translate known navigation groups to the
// Spanish EVE market wording; unfamiliar names retain the source label.
const names:Record<string,string>={
 'Implants & Boosters':'Implantes y potenciadores',
 'Booster':'Potenciador',
 'Boosters':'Potenciadores',
 'Booster Slot 01':'Ranura de potenciador 01',
 'Booster Slot 02':'Ranura de potenciador 02',
 'Booster Slot 03':'Ranura de potenciador 03',
 'Booster Slot 11':'Ranura de potenciador 11',
 'Booster Slot 12':'Ranura de potenciador 12',
 'Booster Slot 14':'Ranura de potenciador 14',
 'Booster Slot 15':'Ranura de potenciador 15',
 'Booster Slot 16':'Ranura de potenciador 16',
 'Booster Slot 17':'Ranura de potenciador 17',
 'Ships':'Naves',
 'Frigates':'Fragatas',
 'Standard Frigates':'Fragatas estándar',
 'Destroyers':'Destructores',
 'Cruisers':'Cruceros',
 'Battlecruisers':'Cruceros de batalla',
 'Battleships':'Acorazados',
 'Industrial Ships':'Naves industriales',
 'Ship Equipment':'Equipo de nave',
 'Ship and Module Modifications':'Modificaciones de naves y módulos',
 'Ammunition & Charges':'Munición y cargas',
 'Projectile Ammo':'Munición de proyectiles',
 'Hybrid Charges':'Cargas híbridas',
 'Frequency Crystals':'Cristales de frecuencia',
 'Missiles':'Misiles',
 'Bombs':'Bombas',
 'Drones':'Drones',
 'Blueprints & Reactions':'Planos y reacciones',
 'Blueprints':'Planos',
 'Manufacture & Research':'Fabricación e investigación',
 'Minerals':'Minerales',
 'Materials':'Materiales',
 'Planetary Infrastructure':'Infraestructura planetaria',
 'Trade Goods':'Mercancías',
 'Skills':'Habilidades',
 'Structures':'Estructuras',
 'Structure Equipment':'Equipo de estructuras',
 'Structure Modifications':'Modificaciones de estructuras',
 'Apparel':'Indumentaria',
 'Ship SKINs':'Diseños de nave',
 'Special Edition Assets':'Artículos de edición especial',
 'Personalization':'Personalización',
 "Pilot's Services":'Servicios del piloto',
 'Minmatar':'Minmatar',
 'Caldari':'Caldari',
 'Amarr':'Amarr',
 'Gallente':'Gallente'
};
export function marketCategorySpanish(label:string):string{
 const exact=names[label];if(exact)return exact;
 const slot=/^Booster Slot (\d+)$/i.exec(label);
 if(slot)return `Ranura de potenciador ${slot[1]}`;
 return label;
}
