# A small, deliberately UNRESOLVED module: the instance count is a variable, the subnet
# comes from a for_each, and one module call is never followed. Read as source, this file
# cannot say how many resources it describes — which is the whole point of the fixture.

provider "aws" {
  region = "eu-west-1"
}

resource "aws_vpc" "main" {
  cidr_block = "10.0.0.0/16"

  tags = {
    Name = "main"
  }
}

resource "aws_subnet" "private" {
  for_each   = var.subnet_cidrs
  vpc_id     = aws_vpc.main.id
  cidr_block = each.value
}

resource "aws_instance" "web" {
  count         = var.web_count
  instance_type = "t3.micro"
  subnet_id     = aws_subnet.private["a"].id
}

data "aws_ami" "ubuntu" {
  most_recent = true
}

module "logging" {
  source = "./modules/logging"
  bucket = "logs"
}
