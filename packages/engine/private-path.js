export const privatePath=name=>/[\p{Cc}\p{Cf}]/u.test(name) || /(?:^|\/)(?:\.env(?:$|\.)|id_(?:rsa|ed25519)$)|\.(?:p12|pfx|key|pem)$/i.test(name);
