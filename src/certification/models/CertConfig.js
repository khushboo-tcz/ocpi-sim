const { mongoose } = require("../../db/connection");

const certConfigSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    value: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    description: {
      type: String,
      default: "",
    },
    updatedBy: {
      type: String,
      default: "SYSTEM",
    },
  },
  {
    collection: "ocpi_certification_configurations",
    timestamps: true,
  }
);

certConfigSchema.index({ key: 1 }, { unique: true });

const CertConfig =
  mongoose.models.CertConfig || mongoose.model("CertConfig", certConfigSchema);

module.exports = CertConfig;
