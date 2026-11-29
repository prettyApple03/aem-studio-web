// Spring moduli and stiffnesses of the two AEM models. These are the exact
// coefficients of routeb_aem.assemble in the original solver.
//
//   standard  (baseline)  k_n = E*A/L,            k_s = 2*G*A/L,  no diagonal spring
//   diagonal  (routeb)    k_n = [E/(1+nu)]*A/L,   k_s = 2*G_s*A/L with
//                         G_s = E(1-3nu)/[2(1-nu^2)],  k_d = [nu*E/(1-nu^2)]*t
//
// A is the tributary area of one spring on a face and L the centre distance.
// G_s vanishes at nu = 1/3 and is negative above it.
export const SHEAR_LIMIT_NU = 1 / 3;

// Moduli in the unit of E: face normal, face shear (G or G_s) and the
// coupling modulus of the diagonal springs (k_d / t).
export function springModuli(model, E, nu) {
  return model === 'diagonal'
    ? {normal: E / (1 + nu), shear: E * (1 - 3 * nu) / (2 * (1 - nu * nu)), diagonal: E * nu / (1 - nu * nu)}
    : {normal: E, shear: E / (2 * (1 + nu)), diagonal: 0};
}

// Stiffness of one spring [N/m] on a vertical and on a horizontal face, and of
// one diagonal spring. `field` holds the mesh, the material and the model.
export function springStiffness(field) {
  const {elasticModulus, nu, thickness, springsPerFace, width, height} = field;
  const moduli = springModuli(field.model, elasticModulus, nu);
  const face = (length, spacing) => ({
    normal: moduli.normal * thickness * length / (springsPerFace * spacing),
    shear: 2 * moduli.shear * thickness * length / (springsPerFace * spacing)
  });
  return {vertical: face(height, width), horizontal: face(width, height), diagonal: moduli.diagonal * thickness};
}
