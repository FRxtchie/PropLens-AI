# Prediction engine source omitted

The Python inference implementation is not included in the public source export because its
ownership and redistribution rights have not been confirmed. The trained model bundle, private
snapshots, and row-level replay artifacts are also excluded. No executable prediction-engine source
is present in this directory.

The live service uses a private loopback process. To run the public source without that separately
authorized implementation, set `PROPLENS_PREDICTION_DISABLED=1`. Obtain any engine source, model
bundle, or reference data from its owner only under a rights-cleared agreement; these assets cannot
be reconstructed from this repository.

See [the prediction-service guide](../README.md) and [project methodology](../../docs/METHODOLOGY.md).
