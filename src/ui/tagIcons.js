// ══════════════════════════════════════════
// TAG ICONS — Compact filled food & modifier SVGs
// ══════════════════════════════════════════
// Pure solid-fill vector symbols (viewBox 0 0 24 24).
// STRICT DESIGN: no strokes, no outlines, no borders,
// no containers, no badges, no circles/squares/backgrounds.
// Internal details use transparent evenodd negative-space cutouts.
// Exceptions per spec: Poultry (pink/white), Shellfish (coral/white eyes),
// Protein Shakes (light-gray body / blue lid), Smoked (meat / smoke wisps),
// Fried (golden fries / metal basket), Baked & Boiled (steam wisps),
// and Unsweetened (white sugar cubes / red cross).

function escAttrSafe(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Returns pure SVG inner markup for a given icon key, fill color, and optional secondary color.
 * All shapes rely purely on solid fill + optional evenodd negative space. Zero strokes, zero rects.
 */
function buildIconMarkup(iconKey, color, secondaryColor = '#ffffff') {
  const fill = escAttrSafe(color || '#ececec');
  const sec = escAttrSafe(secondaryColor || '#ffffff');

  switch (iconKey) {
    // ═══ FOOD IDENTITY CATEGORIES (12) ═══

    // Filled fish facing diagonally bottom-left (head↙, tail↗)
    case 'fish':
      return `
        <g transform="rotate(135 12 12)">
          <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
            d="M22.2 12C19.6 8.3 15.8 6.8 11.7 7.1L10.3 4.8L8.3 7.7C7.6 8 6.9 8.3 6.3 8.8L2.2 5.4V18.6L6.3 15.2C6.9 15.7 7.6 16 8.3 16.3L10.2 19L11.7 16.9C15.8 17.2 19.6 15.7 22.2 12ZM17.6 11.1A1.15 1.15 0 1 1 17.6 13.4A1.15 1.15 0 1 1 17.6 11.1Z"/>
        </g>`;

    // Filled beef / T-bone steak silhouette with crisp T-bone negative-space cutout
    case 'meat':
      return `
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M4.2 5.4C6.4 3.4 10.6 3.1 14.9 4.5C19.2 5.9 21.8 8.6 21.5 11.8C21.2 14.6 18.8 16.4 15.8 17.5C13.6 18.3 11.2 19.6 8.4 20.1C5.2 20.7 2.8 19.2 2.4 16.5C2 14 2.8 11.9 3.1 9.8C3.4 8 3.2 6.3 4.2 5.4ZM10.4 7.4C9.5 7.4 8.9 8.1 9.2 8.9C9.4 9.5 10 9.8 10.8 9.8H11.5V15.3C11.5 16 12 16.5 12.7 16.5C13.4 16.5 13.9 16 13.9 15.3V10.4H16.6C17.3 10.4 17.9 9.8 17.9 9.1C17.9 8.4 17.3 7.8 16.6 7.8C14.7 7.6 12.3 7.4 10.4 7.4Z"/>`;

    // Flat solid chicken drumstick tilted 45°: pink meat upper-right, white bone shaft + knobs lower-left
    case 'poultry':
      return `
        <g transform="rotate(-45 12 12)">
          <path fill="${fill}"
            d="M23.1 12C23.1 8.85 20.5 6.65 17.15 6.65C14.55 6.65 12 8.45 10.1 10.05C9.85 10.25 9.7 10.35 9.6 10.4V13.6C9.7 13.65 9.85 13.75 10.1 13.95C12 15.55 14.55 17.35 17.15 17.35C20.5 17.35 23.1 15.15 23.1 12Z"/>
          <path fill="${sec}" data-secondary="true"
            d="M8.95 10.4H6.95A2.35 2.35 0 1 0 2.55 9.35A2.35 2.35 0 0 0 3.7 11.5L4.55 12L3.7 12.5A2.35 2.35 0 1 0 6.95 13.6H8.95Z"/>
        </g>`;

    // Filled white egg with clean transparent internal crescent highlight
    case 'eggs':
      return `
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M12 2.4C15.9 2.4 19.6 9.4 19.6 14.2C19.6 18.7 16.3 21.8 12 21.8C7.7 21.8 4.4 18.7 4.4 14.2C4.4 9.4 8.1 2.4 12 2.4ZM9.8 7.5C8.1 9.6 7.1 12.1 7.1 14.1C7.1 14.8 7.6 15.1 8.1 14.9C8.6 14.7 8.7 14.2 8.7 13.6C8.8 11.8 9.5 9.9 10.6 8.4C11 7.9 10.3 7.1 9.8 7.5Z"/>`;

    // Filled white dairy milk carton silhouette with gable fold & milk-drop cutout
    case 'dairy':
      return `
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M8.1 2.6H15.9V5.1L18.9 8.7V20.4C18.9 21.1 18.3 21.7 17.6 21.7H6.4C5.7 21.7 5.1 21.1 5.1 20.4V8.7L8.1 5.1V2.6ZM8.3 7.2H15.7L14.5 5.6H9.5L8.3 7.2ZM12 11.1C12 11.1 9.3 14.3 9.3 16.1C9.3 17.6 10.5 18.8 12 18.8C13.5 18.8 14.7 17.6 14.7 16.1C14.7 14.3 12 11.1 12 11.1Z"/>`;

    // Fully filled red apple symbol
    case 'fruit':
      return `
        <path fill="${fill}"
          d="M12.2 6.8C12.3 5 13.4 3.2 15.4 2.6C15.9 2.5 16.2 2.9 16 3.4C15.4 4.8 14.3 6.2 12.8 6.8C12.5 7 12.2 7 12.2 6.8Z"/>
        <path fill="${fill}"
          d="M11.6 7.4C11.4 5.5 10.7 4 9.7 3.1C9.3 2.7 8.7 3 8.6 3.5C8.5 3.9 8.7 4.2 9 4.5C9.7 5.2 10.2 6.2 10.4 7.5C8.9 7 7.1 7.1 5.6 8.2C3.5 9.8 2.9 13 4 16.1C5 18.9 7.1 21.6 9.5 21.6C10.5 21.6 11.2 21.1 12 21.1C12.8 21.1 13.5 21.6 14.5 21.6C16.9 21.6 19 18.9 20 16.1C21.1 13 20.5 9.8 18.4 8.2C16.8 7 14.9 6.9 13.3 7.6C12.7 7.9 12.1 7.8 11.6 7.4Z"/>`;

    // Fully filled green cabbage head — widened leaf gaps, zero inner notch
    case 'vegetables':
      return `
        <path fill="${fill}"
          d="M12 2.2C14.7 2.2 17 3.2 18.1 4.9C16.2 4.3 14.2 4 12 4C9.8 4 7.8 4.3 5.9 4.9C7 3.2 9.3 2.2 12 2.2Z"/>
        <path fill="${fill}"
          d="M4.2 6.8C2.4 8.5 1.8 11.2 2.3 14C2.9 17.8 5.4 20.6 9.2 21.5C6.3 18.8 5.1 14.9 5.9 10.7C6.2 9 6.8 7.5 7.6 6.2C6.3 6.2 5.1 6.4 4.2 6.8Z"/>
        <path fill="${fill}"
          d="M19.8 6.8C21.6 8.5 22.2 11.2 21.7 14C21.1 17.8 18.6 20.6 14.8 21.5C17.7 18.8 18.9 14.9 18.1 10.7C17.8 9 17.2 7.5 16.4 6.2C17.7 6.2 18.9 6.4 19.8 6.8Z"/>
        <path fill="${fill}"
          d="M12 6.6C14.6 6.6 16 8.6 15.8 12.1C15.6 16.3 14 19.7 12 21.2C10 19.7 8.4 16.3 8.2 12.1C8 8.6 9.4 6.6 12 6.6Z"/>`;

    // Filled yellowish-brown yuca / cassava root
    case 'tubers':
      return `
        <g transform="rotate(-34 12 12)">
          <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
            d="M1.2 12.6C3.2 12.2 4.8 10.9 7.3 9.7C9.6 8.6 12.3 7.6 15.4 7.7C17.8 7.8 19.5 8.5 20.4 9.5L21 9.5C21.7 9.5 22.2 10.2 22.2 11.2V12.8C22.2 13.8 21.7 14.5 21 14.5H20.3C19.3 15.4 17.5 16.1 15 16C11.9 15.9 9.1 14.9 6.5 14C4.5 13.3 2.8 13 1.2 12.6ZM11.6 10.3C12.3 10.3 13.3 10.3 14 10.3C14.5 10.3 14.5 11.1 14 11.1C13.3 11.1 12.3 11.1 11.6 11.1C11.1 11.1 11.1 10.3 11.6 10.3ZM15.5 12.8C16.4 12.8 17.7 12.8 18.6 12.8C19.1 12.8 19.1 13.6 18.6 13.6C17.7 13.6 16.4 13.6 15.5 13.6C15 13.6 15 12.8 15.5 12.8Z"/>
          <path fill="${fill}" d="M21.4 10.8H22.6C23 10.8 23.3 11.1 23.3 11.6V12.4C23.3 12.9 23 13.2 22.6 13.2H21.4Z"/>
        </g>`;

    // Filled brownish-yellow grain / wheat stalk
    case 'grains':
      return `
        <path fill="${fill}" d="M12 2C13.6 3.5 13.9 5.5 12 7C10.1 5.5 10.4 3.5 12 2Z"/>
        <path fill="${fill}" d="M11.3 6.2C8.7 5.9 6.6 6.8 6.2 8.9C8.2 9.9 10.4 9.5 11.5 7.7Z"/>
        <path fill="${fill}" d="M12.7 6.2C15.3 5.9 17.4 6.8 17.8 8.9C15.8 9.9 13.6 9.5 12.5 7.7Z"/>
        <path fill="${fill}" d="M11.3 10.3C8.5 10 6.3 11 5.9 13.2C8 14.3 10.4 13.8 11.5 11.9Z"/>
        <path fill="${fill}" d="M12.7 10.3C15.5 10 17.7 11 18.1 13.2C16 14.3 13.6 13.8 12.5 11.9Z"/>
        <path fill="${fill}" d="M11.3 14.5C8.6 14.2 6.5 15.2 6.1 17.3C8.1 18.4 10.4 17.9 11.5 16Z"/>
        <path fill="${fill}" d="M12.7 14.5C15.4 14.2 17.5 15.2 17.9 17.3C15.9 18.4 13.6 17.9 12.5 16Z"/>
        <path fill="${fill}" d="M11.2 17.2H12.8V21.7C12.8 22.1 12.4 22.3 12 22.3C11.6 22.3 11.2 22.1 11.2 21.7V17.2Z"/>`;

    // Simple solid filled dark-maroon kidney bean silhouette for Legumes (no pod, no peas, no details)
    case 'legumes':
      return `
        <g transform="rotate(-24 12 12)">
          <path fill="${fill}"
            d="M12.4 2.8C16.9 2.8 19.6 6.7 19.6 12C19.6 17.3 16.9 21.2 12.4 21.2C8.9 21.2 6.4 18.9 6.4 16.1C6.4 14.3 7.7 13.4 7.7 12C7.7 10.6 6.4 9.7 6.4 7.9C6.4 5.1 8.9 2.8 12.4 2.8Z"/>
        </g>`;

    // Filled light-brown peanut in shell
    case 'nuts':
      return `
        <g transform="rotate(38 12 12)">
          <path fill="${fill}"
            d="M12 2.1C15.6 2.1 17.8 4.4 17.8 7.5C17.8 9.4 16.6 10.7 16.6 12C16.6 13.3 18.2 14.7 18.2 17.1C18.2 20.2 15.7 22.1 12 22.1C8.3 22.1 5.8 20.2 5.8 17.1C5.8 14.7 7.4 13.3 7.4 12C7.4 10.7 6.2 9.4 6.2 7.5C6.2 4.4 8.4 2.1 12 2.1Z"/>
        </g>`;

    // Filled coral-red crab with thicker legs & two crisp white eyes (Shellfish, renamed from Seafood)
    case 'shellfish':
    case 'seafood':
      return `
        <path fill="${fill}"
          d="M6.4 8.5C4 6.9 3.4 4.1 5.5 2.7C6 2.4 6.7 2.9 6.4 3.6C6 4.4 6.2 5.4 6.9 6.1C7.6 5.4 8.1 4.3 7.9 3.4C7.8 2.7 8.5 2.3 9 2.9C10.5 4.6 10 7.2 8 8.9L6.4 8.5Z"/>
        <path fill="${fill}"
          d="M17.6 8.5C20 6.9 20.6 4.1 18.5 2.7C18 2.4 17.3 2.9 17.6 3.6C18 4.4 17.8 5.4 17.1 6.1C16.4 5.4 15.9 4.3 16.1 3.4C16.2 2.7 15.5 2.3 15 2.9C13.5 4.6 14 7.2 16 8.9L17.6 8.5Z"/>
        <path fill="${fill}" d="M4.8 11.4L2.1 9.8C1.2 9.3 0.7 10.6 1.5 11.3L4.4 13.6Z"/>
        <path fill="${fill}" d="M4.8 13.9L1.7 13.8C0.8 13.8 0.8 15.3 1.7 15.6L5.3 16.4Z"/>
        <path fill="${fill}" d="M6.2 16.2L3.2 18.1C2.4 18.6 3.1 20 4 19.6L7.9 17.8Z"/>
        <path fill="${fill}" d="M19.2 11.4L21.9 9.8C22.8 9.3 23.3 10.6 22.5 11.3L19.6 13.6Z"/>
        <path fill="${fill}" d="M19.2 13.9L22.3 13.8C23.2 13.8 23.2 15.3 22.3 15.6L18.7 16.4Z"/>
        <path fill="${fill}" d="M17.8 16.2L20.8 18.1C21.6 18.6 20.9 20 20 19.6L16.1 17.8Z"/>
        <ellipse fill="${fill}" cx="12" cy="13.8" rx="7.6" ry="5.6"/>
        <circle fill="${sec}" data-secondary="true" cx="9.2" cy="11.9" r="1.45"/>
        <circle fill="${sec}" data-secondary="true" cx="14.8" cy="11.9" r="1.45"/>`;

    // ═══ ADDITIONAL PRODUCT CATEGORIES (8) ═══

    // Protein Shakes — shaker bottle with distinctly blue lid & whitish light-gray body
    case 'protein_shakes':
      return `
        <path fill="${sec}" data-secondary="true" d="M8.8 2.2H13.4C14.1 2.2 14.7 2.7 14.8 3.4L15 4.4H16.6C17.4 4.4 18 5 18 5.8V6.8H6V5.8C6 5 6.6 4.4 7.4 4.4H8.6V3.4C8.6 2.7 8.1 2.2 8.8 2.2Z"/>
        <path fill="${fill}" d="M6.4 8.2H17.6L16.7 20.1C16.6 21 15.8 21.7 14.9 21.7H9.1C8.2 21.7 7.4 21 7.3 20.1L6.4 8.2Z"/>`;

    // Protein Bars — angled solid energy/protein bar with crisp segment dividers & corner bite
    case 'protein_bars':
      return `
        <g transform="rotate(-35 12 12)">
          <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
            d="M3.2 8.2C3.2 7.2 4 6.4 5 6.4H18.4C17.5 7.4 17.6 8.9 18.7 9.6C18.3 10.6 18.8 11.7 19.8 12C19.3 12.9 19.6 14 20.4 14.5C20.6 15.2 20.6 15.9 20.2 16.5C19.7 17.2 19 17.6 18.1 17.6H5C4 17.6 3.2 16.8 3.2 15.8V8.2ZM8.3 8.1V15.9H9.7V8.1H8.3ZM13.5 8.1V15.9H14.9V8.1H13.5Z"/>
        </g>`;

    // Sweets — vivid pink-purple filled swirl lollipop with crisp white stick
    case 'sweets':
      return `
        <g transform="rotate(-40 12 12)">
          <path fill="${sec}" data-secondary="true"
            d="M10.8 13.4H13.2V21.7C13.2 22.4 12.7 22.9 12 22.9C11.3 22.9 10.8 22.4 10.8 21.7V13.4Z"/>
          <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
            d="M12 1.7C16.2 1.7 19.6 5.1 19.6 9.3C19.6 13.5 16.2 16.9 12 16.9C7.8 16.9 4.4 13.5 4.4 9.3C4.4 5.1 7.8 1.7 12 1.7ZM12 4.3C9.2 4.3 7 6.5 7 9.3C7 10.8 7.6 12.1 8.6 13.1C9.1 13.5 9.9 12.7 9.4 12.2C8.7 11.5 8.2 10.4 8.2 9.3C8.2 7.2 9.9 5.5 12 5.5C13.8 5.5 15.3 6.7 15.7 8.4C15.9 9.5 15.3 10.8 14.3 11.3C13.5 11.7 12.5 11.6 11.8 11.1C11.3 10.7 11.2 10 11.5 9.4C11.7 8.9 12.4 8.8 12.7 9.1C13.2 9.5 14 8.7 13.5 8.2C12.5 7.3 10.8 7.6 10.2 8.9C9.7 10 10.1 11.4 11 12.1C12.2 13 13.8 13.1 15 12.4C16.4 11.6 17.2 9.9 16.9 8.2C16.4 5.9 14.4 4.3 12 4.3Z"/>
        </g>`;

    // Snacks — crisp square cracker with subtle scalloped sides & 4 dock holes
    case 'snacks':
      return `
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M6.2 3.6H17.8C19.2 3.6 20.4 4.8 20.4 6.2V17.8C20.4 19.2 19.2 20.4 17.8 20.4H6.2C4.8 20.4 3.6 19.2 3.6 17.8V6.2C3.6 4.8 4.8 3.6 6.2 3.6ZM8.8 7.5A1.35 1.35 0 1 0 8.8 10.2A1.35 1.35 0 1 0 8.8 7.5ZM15.2 7.5A1.35 1.35 0 1 0 15.2 10.2A1.35 1.35 0 1 0 15.2 7.5ZM8.8 13.8A1.35 1.35 0 1 0 8.8 16.5A1.35 1.35 0 1 0 8.8 13.8ZM15.2 13.8A1.35 1.35 0 1 0 15.2 16.5A1.35 1.35 0 1 0 15.2 13.8Z"/>`;

    // Drinks — filled takeaway cup with flat lid & angled straw
    case 'drinks':
      return `
        <path fill="${fill}" d="M13.3 2.1L15.1 2.6L13.7 7.1H11.9L13.3 2.1Z"/>
        <path fill="${fill}" d="M5.4 6.5H18.6C19.3 6.5 19.7 7 19.7 7.6C19.7 8.2 19.3 8.7 18.6 8.7H5.4C4.7 8.7 4.3 8.2 4.3 7.6C4.3 7 4.7 6.5 5.4 6.5Z"/>
        <path fill="${fill}" d="M6.4 10.1H17.6L16.2 20.4C16.1 21.2 15.4 21.8 14.6 21.8H9.4C8.6 21.8 7.9 21.2 7.8 20.4L6.4 10.1Z"/>`;

    // Sauces / Condiments — classic 1950s American diner red ketchup squeeze bottle
    case 'sauces':
      return `
        <path fill="${fill}" d="M12 1.2L13.7 5.2H10.3L12 1.2Z"/>
        <path fill="${fill}" d="M8.8 5.9H15.2C15.9 5.9 16.4 6.4 16.4 7.1V7.9H7.6V7.1C7.6 6.4 8.1 5.9 8.8 5.9Z"/>
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M8.2 9.1H15.8C17.5 10 18.2 11.4 18.2 13.4V20.5C18.2 21.5 17.4 22.3 16.4 22.3H7.6C6.6 22.3 5.8 21.5 5.8 20.5V13.4C5.8 11.4 6.5 10 8.2 9.1ZM8.4 13.8C9.5 12.6 14.5 12.6 15.6 13.8V17.4C14.5 18.6 9.5 18.6 8.4 17.4V13.8Z"/>`;

    // Bread / Baked Goods — classic sliced bread (rounded top crown, flat bottom)
    case 'bread':
      return `
        <path fill="${fill}"
          d="M7.5 3.6C4.6 3.6 2.7 5.6 2.7 8C2.7 9.6 3.6 10.9 4.8 11.5V19.2C4.8 20.3 5.7 21.2 6.8 21.2H17.2C18.3 21.2 19.2 20.3 19.2 19.2V11.5C20.4 10.9 21.3 9.6 21.3 8C21.3 5.6 19.4 3.6 16.5 3.6C14.8 3.6 13.2 4.1 12 4.7C10.8 4.1 9.2 3.6 7.5 3.6Z"/>`;

    // Ready Meals — filled microwave with door window, control panel buttons & tiny feet
    case 'ready_meals':
      return `
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M3.2 5.4H20.8C21.8 5.4 22.6 6.2 22.6 7.2V17.6C22.6 18.6 21.8 19.4 20.8 19.4H3.2C2.2 19.4 1.4 18.6 1.4 17.6V7.2C1.4 6.2 2.2 5.4 3.2 5.4ZM3.8 7.8V17H15.2V7.8H3.8ZM18.9 8.2A1.35 1.35 0 1 0 18.9 10.9A1.35 1.35 0 1 0 18.9 8.2ZM17.6 12.6V13.9H20.2V12.6H17.6ZM17.6 15.2V16.5H20.2V15.2H17.6Z"/>
        <path fill="${fill}" d="M4.2 19.2H6.8V20.5C6.8 20.9 6.5 21.2 6.1 21.2H4.9C4.5 21.2 4.2 20.9 4.2 20.5V19.2Z"/>
        <path fill="${fill}" d="M17.2 19.2H19.8V20.5C19.8 20.9 19.5 21.2 19.1 21.2H17.9C17.5 21.2 17.2 20.9 17.2 20.5V19.2Z"/>`;

    // ═══ DESCRIPTIVE & PREPARATION MODIFIERS (13) ═══

    // Dried — visibly shriveled piece of meat / jerky with short dehydration wrinkle lines
    case 'dried':
      return `
        <g transform="rotate(24 12 12)">
          <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
            d="M8.8 2.2C11.1 1.9 13.7 2.8 14.9 4.5C15.5 5.4 14.6 6.6 14.9 7.8C15.3 9.2 16.5 10.1 16.1 11.9C15.8 13.2 14.6 14 14.9 15.6C15.2 17 16.3 18.1 15.6 19.7C14.8 21.4 12.8 22.1 10.7 21.8C8.9 21.5 7.5 20.3 7.6 18.5C7.7 17 8.9 16.1 8.5 14.5C8.1 13 6.9 11.9 7.4 10.1C7.8 8.7 9 7.9 8.6 6.3C8.2 4.9 7.2 3.8 7.9 2.9C8.2 2.5 8.5 2.3 8.8 2.2ZM9.8 6.4L12.6 5.6C13.2 5.4 13.4 6.2 12.8 6.5L10 7.3C9.4 7.5 9.2 6.6 9.8 6.4ZM9.3 10.4L13.5 9.4C14.1 9.2 14.3 10.1 13.7 10.3L9.5 11.3C8.9 11.5 8.7 10.6 9.3 10.4ZM10.1 14.1L13.1 13.2C13.7 13 13.9 13.9 13.3 14.1L10.3 15C9.7 15.2 9.5 14.3 10.1 14.1ZM9.8 18L13.2 17.2C13.8 17 14 17.9 13.4 18.1L10 18.9C9.4 19.1 9.2 18.2 9.8 18Z"/>
        </g>`;

    // Smoked — distinct smoked meat cut at bottom with 3 tall, separate, vertical smoke lines above
    case 'smoked':
      return `
        <path fill="${sec}" data-secondary="true"
          d="M5.4 1.6C4.4 3.1 4.4 4.6 5.4 5.9C6.2 7 6.2 8.2 5.4 9.5C5 10.1 5 10.7 5.2 11.4H7.2C6.9 10.8 7 10.3 7.4 9.7C8.4 8.2 8.4 6.5 7.3 5.1C6.5 4.1 6.5 2.9 7.3 1.6H5.4Z"/>
        <path fill="${sec}" data-secondary="true"
          d="M11 1.1C10 2.7 10 4.3 11 5.8C11.8 6.9 11.8 8.2 11 9.5C10.6 10.1 10.6 10.7 10.8 11.4H12.9C12.6 10.8 12.7 10.3 13.1 9.7C14.1 8.1 14.1 6.3 13 4.9C12.2 3.8 12.2 2.5 13 1.1H11Z"/>
        <path fill="${sec}" data-secondary="true"
          d="M16.7 1.8C15.7 3.2 15.7 4.7 16.7 6C17.5 7.1 17.5 8.2 16.7 9.5C16.3 10.1 16.3 10.7 16.5 11.4H18.5C18.2 10.8 18.3 10.3 18.7 9.7C19.7 8.2 19.7 6.5 18.6 5.2C17.8 4.2 17.8 3 18.6 1.8H16.7Z"/>
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M2.8 15.4C2.8 13.9 4.2 12.9 6.2 12.9H16.6C19.5 12.9 21.4 14.5 21.4 17.1C21.4 20.1 18.9 22 14.6 22H7.2C4.6 22 2.8 20.2 2.8 17.8V15.4ZM14.6 15.4C13.7 15.4 13.1 16.1 13.1 17C13.1 17.9 13.7 18.6 14.6 18.6C15.5 18.6 16.2 17.9 16.2 17C16.2 16.1 15.5 15.4 14.6 15.4ZM5.8 15.8C5.1 15.8 4.9 16.6 5.5 16.9C6.8 17.5 8.4 17.7 10.2 17.5C10.9 17.4 10.8 16.4 10.1 16.4C8.6 16.4 7.1 16.2 5.8 15.8Z"/>`;

    // Fried — deep-fat fryer basket with protruding salted golden fries & bubbling/sizzling oil
    case 'fried':
      return `
        <g fill="${fill}">
          <path d="M5.1 4.4L7.4 3.9L8.9 11.8H6.6L5.1 4.4Z"/>
          <path d="M9.1 2.2L11.5 2L12.1 11.8H9.7L9.1 2.2Z"/>
          <path d="M13.3 2.5L15.7 3.1L14.2 11.8H11.8L13.3 2.5Z"/>
          <path d="M16.8 4.8L18.9 5.7L16.4 11.8H14.2L16.8 4.8Z"/>
          <circle cx="3.2" cy="7.8" r="1.25"/>
          <circle cx="4.3" cy="10.4" r="1.5"/>
          <circle cx="8.2" cy="10.5" r="1.4"/>
          <circle cx="13.2" cy="10.6" r="1.35"/>
          <circle cx="17.8" cy="10.1" r="1.45"/>
          <circle cx="19.9" cy="7.7" r="1.15"/>
        </g>
        <g fill="#ffffff" data-secondary="true">
          <circle cx="6.7" cy="5.6" r="0.65"/>
          <circle cx="10.5" cy="4.2" r="0.65"/>
          <circle cx="14.2" cy="5.1" r="0.65"/>
          <circle cx="16.9" cy="7.2" r="0.6"/>
        </g>
        <path fill="${sec}" data-secondary="true" d="M18.6 10.7H22.2C22.8 10.7 23.1 11.2 23.1 11.8C23.1 12.4 22.8 12.9 22.2 12.9H18.4Z"/>
        <path fill="${sec}" data-secondary="true" fill-rule="evenodd" clip-rule="evenodd"
          d="M2.4 11.5H19.4L17.6 20.6C17.4 21.5 16.6 22.1 15.7 22.1H6.1C5.2 22.1 4.4 21.5 4.2 20.6L2.4 11.5ZM6.1 14L6.7 19.1H8.1L7.5 14H6.1ZM10.2 14V19.1H11.6V14H10.2ZM14.3 14L13.7 19.1H15.1L15.7 14H14.3Z"/>`;

    // Breaded — irregular textured chicken nuggets with rough breaded surface dimples/pits
    case 'breaded':
      return `
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M4.8 4.4C6.5 3.1 9.5 3.2 11.2 4.8C12.3 5.8 12.4 7.7 11.7 9.1C11 10.5 9.1 11.2 7.2 11.5C5.1 11.8 3.2 11.4 2.3 10C1.5 8.8 1.9 7.1 2.7 6C3.3 5.3 4 5 4.8 4.4ZM4.9 6.8A0.85 0.85 0 1 0 4.9 8.5A0.85 0.85 0 1 0 4.9 6.8ZM8.4 5.9A0.75 0.75 0 1 0 8.4 7.4A0.75 0.75 0 1 0 8.4 5.9ZM7.8 8.7A0.7 0.7 0 1 0 7.8 10.1A0.7 0.7 0 1 0 7.8 8.7Z"/>
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M15.8 6.4C17.8 5.4 20.6 6.2 21.7 8.1C22.4 9.3 22 10.9 21.3 12C20.5 13.3 18.8 14 16.9 13.9C14.8 13.8 13.1 12.9 12.7 11.3C12.3 9.7 13.2 8.2 14.3 7.3C14.8 6.9 15.3 6.7 15.8 6.4ZM15.5 8.9A0.75 0.75 0 1 0 15.5 10.4A0.75 0.75 0 1 0 15.5 8.9ZM18.8 8.4A0.8 0.8 0 1 0 18.8 10A0.8 0.8 0 1 0 18.8 8.4ZM17.6 11.2A0.75 0.75 0 1 0 17.6 12.7A0.75 0.75 0 1 0 17.6 11.2Z"/>
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M9.6 13C11.9 12.5 14.7 13.2 16 14.9C16.9 16.1 16.6 17.9 15.6 19.3C14.5 20.8 12.4 21.6 10.1 21.5C7.8 21.4 5.9 20.4 5.4 18.7C4.9 17.1 5.6 15.4 6.9 14.3C7.7 13.6 8.6 13.2 9.6 13ZM8.4 16.2A0.85 0.85 0 1 0 8.4 17.9A0.85 0.85 0 1 0 8.4 16.2ZM11.9 15.2A0.75 0.75 0 1 0 11.9 16.7A0.75 0.75 0 1 0 11.9 15.2ZM13.5 17.7A0.8 0.8 0 1 0 13.5 19.3A0.8 0.8 0 1 0 13.5 17.7ZM10.3 18.7A0.7 0.7 0 1 0 10.3 20.1A0.7 0.7 0 1 0 10.3 18.7Z"/>`;

    // Baked — baked loaf with small rising steam wisps above it
    case 'baked':
      return `
        <path fill="${sec}" data-secondary="true"
          d="M7.6 1.8C6.3 3.1 6.3 4.5 7.6 5.6C8.3 6.2 8.3 6.9 7.6 7.7H9.2C10.3 6.6 10.3 5.2 9.1 4.2C8.3 3.5 8.3 2.7 9.1 1.8H7.6Z"/>
        <path fill="${sec}" data-secondary="true"
          d="M12.2 1.2C10.9 2.5 10.9 4 12.2 5.2C13 5.9 13 6.7 12.2 7.7H13.8C14.9 6.5 14.9 5 13.7 3.9C12.9 3.2 12.9 2.3 13.7 1.2H12.2Z"/>
        <path fill="${sec}" data-secondary="true"
          d="M16.4 2.4C15.2 3.5 15.2 4.7 16.4 5.7C17 6.3 17 6.9 16.4 7.7H17.9C18.9 6.7 18.9 5.5 17.8 4.5C17.1 3.9 17.1 3.2 17.8 2.4H16.4Z"/>
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M12 8.9C17.4 8.9 21.6 12.2 21.6 17C21.6 19 20 20.6 17.8 20.6H6.2C4 20.6 2.4 19 2.4 17C2.4 12.2 6.6 8.9 12 8.9ZM8.6 12.6C7.9 13.3 7.2 14.3 6.9 15.4C6.7 16.1 7.7 16.4 8 15.7C8.4 14.8 9 13.9 9.6 13.3C10.1 12.8 9.2 12 8.6 12.6ZM14.2 12.6C13.5 13.3 12.8 14.3 12.5 15.4C12.3 16.1 13.3 16.4 13.6 15.7C14 14.8 14.6 13.9 15.2 13.3C15.7 12.8 14.8 12 14.2 12.6Z"/>`;

    // Boiled — existing cooking pot with visible rising steam wisps
    case 'boiled':
      return `
        <path fill="${sec}" data-secondary="true"
          d="M7.6 1.8C6.3 3.2 6.3 4.8 7.6 6C8.4 6.7 8.4 7.5 7.6 8.4H9.3C10.4 7.2 10.4 5.7 9.2 4.6C8.3 3.8 8.3 2.9 9.2 1.8H7.6Z"/>
        <path fill="${sec}" data-secondary="true"
          d="M12.1 1.1C10.8 2.6 10.8 4.4 12.1 5.7C12.9 6.5 12.9 7.4 12.1 8.4H13.8C14.9 7.1 14.9 5.4 13.7 4.2C12.8 3.4 12.8 2.3 13.7 1.1H12.1Z"/>
        <path fill="${sec}" data-secondary="true"
          d="M16.4 2.5C15.2 3.8 15.2 5.2 16.4 6.3C17.1 6.9 17.1 7.6 16.4 8.4H18C19 7.3 19 6 17.9 4.9C17.1 4.2 17.1 3.4 17.9 2.5H16.4Z"/>
        <path fill="${fill}" d="M2.2 10.8H4.6V12.8H2.2C1.6 12.8 1.3 12.3 1.3 11.8C1.3 11.3 1.6 10.8 2.2 10.8Z"/>
        <path fill="${fill}" d="M19.4 10.8H21.8C22.4 10.8 22.7 11.3 22.7 11.8C22.7 12.3 22.4 12.8 21.8 12.8H19.4Z"/>
        <path fill="${fill}" d="M4.2 9.8H19.8V17.7C19.8 19.9 17.9 21.7 15.6 21.7H8.4C6.1 21.7 4.2 19.9 4.2 17.7V9.8Z"/>`;

    // Canned — filled cylindrical tin can with crisp top rim band & center label cutout
    case 'canned':
      return `
        <ellipse fill="${fill}" cx="12" cy="4.4" rx="6.8" ry="2.2"/>
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M5.2 6.8C6.9 8.1 9.3 8.8 12 8.8C14.7 8.8 17.1 8.1 18.8 6.8V19.2C18.8 20.6 15.8 21.8 12 21.8C8.2 21.8 5.2 20.6 5.2 19.2V6.8ZM7.8 11.8V15.4C9.1 16 10.5 16.3 12 16.3C13.5 16.3 14.9 16 16.2 15.4V11.8C14.9 12.4 13.5 12.7 12 12.7C10.5 12.7 9.1 12.4 7.8 11.8Z"/>`;

    // Powdered — filled scoop with handle & rounded mound of powder
    case 'powdered':
      return `
        <path fill="${fill}"
          d="M5.4 12.2C5.9 8.6 8.3 6.2 11.2 6.2C14.1 6.2 16.5 8.6 17 12.2H5.4Z"/>
        <path fill="${fill}"
          d="M3.2 13.4H16.8L21.3 11.3C22 11 22.7 11.5 22.6 12.2C22.5 12.8 22.2 13.2 21.6 13.5L16.9 15.7C16.1 18.6 13.5 20.4 10.3 20.4C6.4 20.4 3.4 17.4 3.2 13.4Z"/>`;

    // Sweetened — 3 stacked white isometric sugar cubes (2 bottom, 1 top)
    case 'sweetened':
      return `
        <g fill="${fill}">
          <path d="M12 2.2L16.4 4.6L12 7L7.6 4.6Z"/>
          <path d="M7.2 5.4L11.6 7.8V11.4L7.2 9Z"/>
          <path d="M16.8 5.4V9L12.4 11.4V7.8Z"/>
          <path d="M6.6 10.6L11 13L6.6 15.4L2.2 13Z"/>
          <path d="M1.8 13.8L6.2 16.2V20.9L1.8 18.5Z"/>
          <path d="M11.4 13.8V18.5L7 20.9V16.2Z"/>
          <path d="M17.4 10.6L21.8 13L17.4 15.4L13 13Z"/>
          <path d="M12.6 13.8L17 16.2V20.9L12.6 18.5Z"/>
          <path d="M22.2 13.8V18.5L17.8 20.9V16.2Z"/>
        </g>`;

    // Unsweetened — same 3 stacked white sugar cubes with a clearly visible red cross over them
    case 'unsweetened':
      return `
        <g fill="${fill}">
          <path d="M12 2.2L16.4 4.6L12 7L7.6 4.6Z"/>
          <path d="M7.2 5.4L11.6 7.8V11.4L7.2 9Z"/>
          <path d="M16.8 5.4V9L12.4 11.4V7.8Z"/>
          <path d="M6.6 10.6L11 13L6.6 15.4L2.2 13Z"/>
          <path d="M1.8 13.8L6.2 16.2V20.9L1.8 18.5Z"/>
          <path d="M11.4 13.8V18.5L7 20.9V16.2Z"/>
          <path d="M17.4 10.6L21.8 13L17.4 15.4L13 13Z"/>
          <path d="M12.6 13.8L17 16.2V20.9L12.6 18.5Z"/>
          <path d="M22.2 13.8V18.5L17.8 20.9V16.2Z"/>
        </g>
        <path fill="${sec}" data-secondary="true"
          d="M5.1 3.3L12 10.2L18.9 3.3L20.7 5.1L13.8 12L20.7 18.9L18.9 20.7L12 13.8L5.1 20.7L3.3 18.9L10.2 12L3.3 5.1Z"/>`;

    // Processed — compact 2-peak factory with single chimney & 2 windows
    case 'processed':
      return `
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M3.4 4.8H6.8V11.6L13.4 7.8V11.6L20.6 7.8V20.6H3.4V4.8ZM6.8 14.8V17.6H9.8V14.8H6.8ZM13.6 14.8V17.6H16.6V14.8H13.6Z"/>`;

    // Ultra-processed — larger, more industrial 3-peak factory with dual smokestacks, smoke puffs & 2 window rows
    case 'ultra_processed':
      return `
        <circle fill="${fill}" cx="4.8" cy="2.6" r="1.4"/>
        <circle fill="${fill}" cx="9.8" cy="2.1" r="1.5"/>
        <path fill="${fill}" fill-rule="evenodd" clip-rule="evenodd"
          d="M2.2 5.1H5.6V10.1L7.8 8.9V4.4H11V9.6L15.8 7V10.4L21.8 7V21.6H2.2V5.1ZM5 12.6V15.2H7.6V12.6H5ZM10.7 12.6V15.2H13.3V12.6H10.7ZM16.4 12.6V15.2H19V12.6H16.4ZM5 17.2V19.6H7.6V17.2H5ZM10.7 17.2V19.6H13.3V17.2H10.7ZM16.4 17.2V19.6H19V17.2H16.4Z"/>`;

    // Frozen — chunky solid geometric snowflake (unchanged)
    case 'frozen':
      return `
        <g fill="${fill}">
          <path d="M10.7 2.1H13.3V21.9H10.7Z"/>
          <path d="M10.7 2.1H13.3V21.9H10.7Z" transform="rotate(60 12 12)"/>
          <path d="M10.7 2.1H13.3V21.9H10.7Z" transform="rotate(120 12 12)"/>
          <circle cx="12" cy="12" r="3.4"/>
          <path d="M8.4 4.2L12 6.8L15.6 4.2L14.7 2.8L12 4.6L9.3 2.8Z"/>
          <path d="M8.4 19.8L12 17.2L15.6 19.8L14.7 21.2L12 19.4L9.3 21.2Z"/>
          <path d="M8.4 4.2L12 6.8L15.6 4.2L14.7 2.8L12 4.6L9.3 2.8Z" transform="rotate(60 12 12)"/>
          <path d="M8.4 19.8L12 17.2L15.6 19.8L14.7 21.2L12 19.4L9.3 21.2Z" transform="rotate(60 12 12)"/>
          <path d="M8.4 4.2L12 6.8L15.6 4.2L14.7 2.8L12 4.6L9.3 2.8Z" transform="rotate(120 12 12)"/>
          <path d="M8.4 19.8L12 17.2L15.6 19.8L14.7 21.2L12 19.4L9.3 21.2Z" transform="rotate(120 12 12)"/>
        </g>`;

    // Minimal solid filled fallback diamond symbol for custom tags
    case 'custom':
    default:
      return `<path fill="${fill}" d="M12 2.5L21.5 12L12 21.5L2.5 12Z"/>`;
  }
}

/**
 * Renders a compact, pure filled SVG food identity or modifier icon.
 */
export function renderTagIconSvg(tag, { size = 16, className = '', decorative = false } = {}) {
  const name = tag?.name || 'Tag';
  const iconKey = tag?.icon || 'custom';
  const color = tag?.color || '#ececec';
  const secondaryColor = tag?.secondaryColor || '#ffffff';
  const cls = className ? `food-tag-icon ${className}` : 'food-tag-icon';
  const a11yAttrs = decorative
    ? 'aria-hidden="true"'
    : `role="img" aria-label="${escAttrSafe(name)}"`;

  return `<svg class="${escAttrSafe(cls)}" viewBox="0 0 24 24" width="${size}" height="${size}" focusable="false" ${a11yAttrs} data-tag-icon="${escAttrSafe(iconKey)}">${buildIconMarkup(iconKey, color, secondaryColor)}</svg>`;
}

/**
 * Renders an inline strip of small filled tag icons directly beside an ingredient title.
 * When assigned tags exceed `maxVisible`, renders a compact monochrome `+N` overflow button.
 */
export function renderTagIconStripHtml(tags, {
  maxVisible = 3,
  size = 16,
  context = 'title',
  ingIndex = null,
  ingId = null
} = {}) {
  if (!Array.isArray(tags) || tags.length === 0) return '';

  const cap = Math.max(1, maxVisible);
  const hasOverflow = tags.length > cap;
  const visibleTags = hasOverflow ? tags.slice(0, cap) : tags;
  const hiddenCount = hasOverflow ? tags.length - visibleTags.length : 0;
  const hiddenNames = hasOverflow ? tags.slice(cap).map(t => t.name).join(', ') : '';
  const allNames = tags.map(t => t.name).join(', ');
  const dataAttrs = [
    ingIndex !== null && ingIndex !== undefined ? `data-ing-index="${ingIndex}"` : '',
    ingId ? `data-ing-id="${escAttrSafe(ingId)}"` : ''
  ].filter(Boolean).join(' ');

  const iconsHtml = visibleTags.map(tag => {
    const label = escAttrSafe(tag.name);
    return `<button type="button" class="ing-title-tag-btn" data-tag-inspect="${escAttrSafe(tag.id)}" data-tag-name="${label}" ${dataAttrs} title="${label}" aria-label="${label}">${renderTagIconSvg(tag, { size, decorative: true })}</button>`;
  }).join('');

  const overflowHtml = hasOverflow
    ? `<button type="button" class="ing-tags-overflow-btn" data-tag-overflow="true" ${dataAttrs} title="${escAttrSafe(`More tags: ${hiddenNames}`)}" aria-label="${escAttrSafe(`${hiddenCount} more tag${hiddenCount === 1 ? '' : 's'}: ${hiddenNames}`)}">+${hiddenCount}</button>`
    : '';

  return `<span class="ing-title-tags ing-title-tags--${escAttrSafe(context)}" role="group" aria-label="${escAttrSafe(`Tags: ${allNames}`)}">${iconsHtml}${overflowHtml}</span>`;
}

export const TAG_ICON_LABELS = Object.freeze({
  fish: 'Fish',
  meat: 'Meat',
  poultry: 'Poultry',
  eggs: 'Eggs',
  dairy: 'Dairy',
  fruit: 'Fruit',
  vegetables: 'Vegetables',
  tubers: 'Tubers',
  grains: 'Grains',
  legumes: 'Legumes',
  nuts: 'Nuts',
  shellfish: 'Shellfish',
  protein_shakes: 'Protein Shakes',
  protein_bars: 'Protein Bars',
  sweets: 'Sweets',
  snacks: 'Snacks',
  drinks: 'Drinks',
  sauces: 'Sauces / Condiments',
  bread: 'Bread / Baked Goods',
  ready_meals: 'Ready Meals',
  dried: 'Dried',
  smoked: 'Smoked',
  fried: 'Fried',
  breaded: 'Breaded',
  baked: 'Baked',
  boiled: 'Boiled',
  canned: 'Canned',
  powdered: 'Powdered',
  sweetened: 'Sweetened',
  unsweetened: 'Unsweetened',
  processed: 'Processed',
  ultra_processed: 'Ultra-processed',
  frozen: 'Frozen',
  custom: 'Diamond'
});
