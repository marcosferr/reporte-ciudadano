/**
 * Redirección permanente (301) de un dominio viejo al nuevo, conservando ruta y query.
 *
 * Es una distribución de CloudFront aparte, sin origen real: una CloudFront Function responde el 301
 * en el viewer-request. No tiene costo fijo. Se usa para ciudadano.tereredev.com, cuyo DNS sigue en
 * Hostinger: el certificado (CERT_ARN) se valida a mano y el CNAME apunta a la salida `redirect`.
 */
export function createLegacyRedirect(opts: { from: string; to: string; cert: string; dependsOn: $util.Input<$util.Resource>[] }) {
  const fn = new aws.cloudfront.Function("LegacyRedirectFunction", {
    runtime: "cloudfront-js-2.0",
    publish: true,
    code: `function handler(event) {
  var qs = event.request.querystring;
  var parts = [];
  for (var k in qs) {
    var vals = qs[k].multiValue ? qs[k].multiValue.map(function (m) { return m.value; }) : [qs[k].value];
    for (var i = 0; i < vals.length; i++) parts.push(vals[i] === "" ? k : k + "=" + vals[i]);
  }
  var location = "https://${opts.to}" + event.request.uri + (parts.length ? "?" + parts.join("&") : "");
  return {
    statusCode: 301,
    statusDescription: "Moved Permanently",
    headers: { location: { value: location }, "cache-control": { value: "max-age=86400" } },
  };
}`,
  });

  const distribution = new aws.cloudfront.Distribution(
    "LegacyRedirect",
    {
      enabled: true,
      comment: `Redirect ${opts.from} -> ${opts.to}`,
      aliases: [opts.from],
      priceClass: "PriceClass_100",
      // La función responde antes de llegar al origen; igual CloudFront exige uno.
      origins: [{
        originId: "target",
        domainName: opts.to,
        customOriginConfig: { httpPort: 80, httpsPort: 443, originProtocolPolicy: "https-only", originSslProtocols: ["TLSv1.2"] },
      }],
      defaultCacheBehavior: {
        targetOriginId: "target",
        viewerProtocolPolicy: "redirect-to-https",
        allowedMethods: ["GET", "HEAD"],
        cachedMethods: ["GET", "HEAD"],
        cachePolicyId: "4135ea2d-6df8-44a3-9df3-4b5a84be39ad", // Managed-CachingDisabled
        functionAssociations: [{ eventType: "viewer-request", functionArn: fn.arn }],
      },
      restrictions: { geoRestriction: { restrictionType: "none" } },
      viewerCertificate: { acmCertificateArn: opts.cert, sslSupportMethod: "sni-only", minimumProtocolVersion: "TLSv1.2_2021" },
    },
    // El alias tiene que salir primero de la distribución principal: CloudFront no permite el mismo CNAME en dos.
    { dependsOn: opts.dependsOn },
  );

  return distribution;
}
