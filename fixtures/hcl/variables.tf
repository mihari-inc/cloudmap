# A second file of the same module: a Terraform module is a directory, not a file.

variable "web_count" {
  type    = number
  default = 2
}

variable "subnet_cidrs" {
  type    = map(string)
  default = { a = "10.0.1.0/24", b = "10.0.2.0/24" }
}
