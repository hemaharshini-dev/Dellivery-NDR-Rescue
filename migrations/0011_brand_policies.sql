CREATE TABLE brand_policies (
  tenant TEXT NOT NULL,
  brand TEXT NOT NULL,
  settings TEXT NOT NULL CHECK (json_valid(settings)),
  PRIMARY KEY (tenant, brand)
);
