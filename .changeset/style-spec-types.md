---
'@earthkit/globe': minor
---

`<StyleLayer>` props are a union on `type`, with `paint`, `layout` and `filter` typed from the MapLibre style-spec (a misspelled or wrong-type property is a compile error), `style` and `setStyle` take a `StyleSpecification`, and `setPaintProperty`, `setLayoutProperty` and `setFilter` take typed values. A plugin's layer type is a generic argument: `<StyleLayer<'striped-fill'> />`. New exported types: `StyleLayerPaint`, `StyleLayerLayout`, `StyleFilter`, `StylePropertyValue`, `StyleSpecification`, `ExpressionSpecification` and the other style-spec names.
